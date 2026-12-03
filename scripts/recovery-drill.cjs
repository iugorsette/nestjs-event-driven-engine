const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { Queue } = require('bullmq');
const { Pool } = require('pg');

const {
  EVENT_QUEUE_NAME,
  ORDER_EVENTS_QUEUE_NAME,
  ORDER_PROJECTED_EVENT_TYPE,
} = require('../dist/events/queue/event-queue.constants');
const {
  PostgresEventStore,
} = require('../dist/persistence/postgres-event-store');
const exec = promisify(execFile);
const database = 'hteda_drill';
const restoredDatabase = 'hteda_restored';
const archive = '/tmp/hteda-recovery.dump';
const apiKey = randomBytes(32).toString('hex');
const interruptedJobs = 3;
const controller = new AbortController();
const containers = [];
const apps = [];
const pools = [];
const interrupt = () =>
  controller.abort(new Error('Recovery drill interrupted.'));

function docker(...args) {
  return exec('docker', args, { timeout: 120_000 }).then(({ stdout }) =>
    stdout.trim(),
  );
}

async function startContainer(internalPort, ...args) {
  controller.signal.throwIfAborted();
  const id = await docker(
    'run',
    '--rm',
    '-d',
    '-p',
    `127.0.0.1::${internalPort}`,
    ...args,
  );
  containers.unshift(id);
  const binding = await docker('port', id, `${internalPort}/tcp`);
  const match = /^127\.0\.0\.1:(\d+)$/.exec(binding);
  assert.ok(match, 'Expected a Docker loopback port.');
  return { id, port: Number(match[1]) };
}

async function waitFor(description, check, timeoutMs = 15_000) {
  const deadline = performance.now() + timeoutMs;
  do {
    controller.signal.throwIfAborted();
    const result = await check();
    if (result) return result;
    await delay(100, undefined, { signal: controller.signal });
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${description}.`);
}

function launch(cwd, env, ...args) {
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const app = { child, output: '' };
  app.closed = new Promise((resolve, reject) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
    child.once('error', reject);
  });
  app.closed.catch(() => {});
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      app.output = (app.output + chunk.toString()).slice(-24_000);
    });
  }
  apps.unshift(app);
  return app;
}

async function stop(app, signal = 'SIGTERM') {
  if (app.child.exitCode !== null || app.child.signalCode !== null)
    return app.closed;
  app.child.kill(signal);
  return Promise.race([
    app.closed,
    delay(8_000, undefined, { ref: false }).then(() => {
      app.child.kill('SIGKILL');
      return app.closed;
    }),
  ]);
}

function newOrder() {
  const eventId = randomUUID();
  return {
    eventId,
    eventType: 'order.created',
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    payload: { orderId: `drill-${eventId}`, totalCents: 4200 },
  };
}

async function snapshot(pool) {
  const [orders, receipts, outgoing] = await Promise.all([
    pool.query(
      'select order_id, event_id, total_cents, occurred_at from order_projection order by event_id',
    ),
    pool.query(
      'select event_id, fingerprint, event_type, processed_at::text from processed_events order by event_id',
    ),
    pool.query(
      `select source_event_id, event, created_at::text, published_at::text
       from event_outbox order by source_event_id`,
    ),
  ]);
  return {
    orders: orders.rows,
    receipts: receipts.rows,
    outgoing: outgoing.rows,
  };
}

function assertPersisted(state, events) {
  const expected = [...events].sort((a, b) =>
    a.eventId.localeCompare(b.eventId),
  );
  assert.deepEqual(
    state.orders,
    expected.map((event) => ({
      order_id: event.payload.orderId,
      event_id: event.eventId,
      total_cents: String(event.payload.totalCents),
      occurred_at: new Date(event.occurredAt),
    })),
  );
  assert.deepEqual(
    state.receipts.map((receipt) => [receipt.event_id, receipt.event_type]),
    expected.map((event) => [event.eventId, event.eventType]),
  );
  assert.deepEqual(
    state.outgoing.map(({ source_event_id, event }) => [
      source_event_id,
      event.eventType,
      event.payload,
    ]),
    expected.map((event) => [
      event.eventId,
      ORDER_PROJECTED_EVENT_TYPE,
      {
        ...event.payload,
        sourceEventId: event.eventId,
      },
    ]),
  );
}

async function main() {
  const workspace = await mkdtemp(join(tmpdir(), 'hteda-recovery-'));
  let queue;
  let outgoingQueue;
  let result;
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const redis = await startContainer(
      6379,
      'redis:7.4-alpine',
      'redis-server',
      '--appendonly',
      'yes',
      '--appendfsync',
      'everysec',
      '--maxmemory',
      '512mb',
      '--maxmemory-policy',
      'noeviction',
    );
    const postgres = await startContainer(
      5432,
      '-e',
      'POSTGRES_USER=hteda',
      '-e',
      'POSTGRES_PASSWORD=hteda',
      '-e',
      `POSTGRES_DB=${database}`,
      'postgres:17-alpine',
    );
    await waitFor('Redis and Postgres', async () => {
      const results = await Promise.allSettled([
        docker('exec', redis.id, 'redis-cli', 'ping'),
        docker(
          'exec',
          postgres.id,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'hteda',
          '-d',
          database,
        ),
      ]);
      return results.every(({ status }) => status === 'fulfilled');
    });

    const databaseUrl = (name) =>
      `postgresql://hteda:hteda@127.0.0.1:${postgres.port}/${name}`;
    const env = {
      NODE_ENV: 'test',
      REDIS_URL: `redis://127.0.0.1:${redis.port}/0`,
      DATABASE_URL: databaseUrl(database),
      INGEST_API_KEY: apiKey,
      WORKER_CONCURRENCY: String(interruptedJobs),
    };
    const appFile = resolve('dist/create-app.js');
    const configFile = resolve('dist/config/app-config.js');
    const workerFile = resolve('dist/worker.js');
    await exec(process.execPath, [resolve('dist/persistence/migrate.js')], {
      cwd: workspace,
      env,
      timeout: 15_000,
    });
    const launchApi = `
      const { createApp } = require(${JSON.stringify(appFile)});
      const { loadAppConfig } = require(${JSON.stringify(configFile)});
      createApp(loadAppConfig()).then(async (app) => {
        app.enableShutdownHooks();
        await app.listen(0, '127.0.0.1');
        console.log('drill.api=' + await app.getUrl());
      }).catch((error) => {
        console.error(error.message);
        process.exit(1);
      });
    `;
    const api = launch(workspace, env, '-e', launchApi);
    const apiUrl = await waitFor(
      'API startup',
      () => /drill\.api=(http:\/\/127\.0\.0\.1:\d+)/.exec(api.output)?.[1],
    );
    const initialWorker = launch(workspace, env, workerFile);
    const connection = { host: '127.0.0.1', port: redis.port };
    queue = new Queue(EVENT_QUEUE_NAME, { connection });
    outgoingQueue = new Queue(ORDER_EVENTS_QUEUE_NAME, { connection });
    const original = new Pool({
      connectionString: env.DATABASE_URL,
      connectionTimeoutMillis: 3_000,
      statement_timeout: 5_000,
    });
    pools.push(original);

    async function post(event) {
      const response = await fetch(`${apiUrl}/events`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(3_000),
      });
      assert.equal(response.status, 202);
      assert.deepEqual(await response.json(), {
        eventId: event.eventId,
        status: 'accepted',
      });
    }

    async function waitForJobs(events, target, timeoutMs) {
      return waitFor(
        `all expected jobs to reach ${target}`,
        async () => {
          const states = await Promise.all(
            events.map((event) => queue.getJobState(event.eventId)),
          );
          assert.ok(
            !states.includes('failed'),
            `Unexpected failed job: ${states.join(', ')}.`,
          );
          return states.every((state) => state === target);
        },
        timeoutMs,
      );
    }

    const warmup = newOrder();
    await post(warmup);
    await waitForJobs([warmup], 'completed');
    await waitFor(
      'warmup outbox publication',
      async () => (await snapshot(original)).outgoing[0]?.published_at,
    );
    const interrupted = Array.from({ length: interruptedJobs }, newOrder);
    const lock = await original.connect();
    let crashedAt;
    try {
      await lock.query('begin');
      await lock.query('lock table order_projection in access exclusive mode');
      await Promise.all(interrupted.map(post));
      await waitFor(
        'worker sessions blocked on the projection write',
        async () => {
          const { rows } = await original.query(
            `select count(*)::int as blocked from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock' and query like $1`,
            ['insert into order_projection%'],
          );
          return rows[0].blocked === interruptedJobs;
        },
        4_000,
      );
      await waitForJobs(interrupted, 'active', 1_000);
      crashedAt = performance.now();
      assert.equal((await stop(initialWorker, 'SIGKILL')).signal, 'SIGKILL');
    } finally {
      try {
        await lock.query('rollback');
      } finally {
        lock.release();
      }
    }

    const offline = newOrder();
    await post(offline);
    await waitForJobs([offline], 'waiting');
    await waitForJobs(interrupted, 'active');
    assertPersisted(await snapshot(original), [warmup]);
    const worker = launch(workspace, env, workerFile);
    const events = [warmup, ...interrupted, offline];
    console.error(
      'Worker stopped with 3 active jobs. Waiting for BullMQ stalled-job recovery.',
    );
    await waitForJobs(events, 'completed', 90_000);
    const recoveryMs = Math.round(performance.now() - crashedAt);
    for (const event of interrupted) {
      assert.equal((await queue.getJob(event.eventId)).attemptsStarted, 2);
    }
    await waitFor('outbox publication for all recovered jobs', async () => {
      const { outgoing } = await snapshot(original);
      return (
        outgoing.length === events.length &&
        outgoing.every((row) => row.published_at)
      );
    });
    await stop(worker);

    // Commit one more order with the publisher offline to back up a pending event.
    const pending = newOrder();
    await new PostgresEventStore(original).process(pending);
    const baseline = await snapshot(original);
    assertPersisted(baseline, [...events, pending]);
    const pendingRecord = baseline.outgoing.find(
      (row) => row.source_event_id === pending.eventId,
    );
    assert.equal(pendingRecord.published_at, null);
    assert.equal(
      await outgoingQueue.getJob(pendingRecord.event.eventId),
      undefined,
    );

    const dumpStarted = performance.now();
    await docker(
      'exec',
      postgres.id,
      'pg_dump',
      '-U',
      'hteda',
      '-d',
      database,
      '-Fc',
      '-f',
      archive,
    );
    const dumpMs = Math.round(performance.now() - dumpStarted);
    const archiveBytes = Number(
      (await docker('exec', postgres.id, 'wc', '-c', archive)).split(/\s+/)[0],
    );
    assert.ok(archiveBytes > 0);
    const restoreStarted = performance.now();
    await docker(
      'exec',
      postgres.id,
      'createdb',
      '-U',
      'hteda',
      restoredDatabase,
    );
    await docker(
      'exec',
      postgres.id,
      'pg_restore',
      '-U',
      'hteda',
      '-d',
      restoredDatabase,
      '--single-transaction',
      '--no-owner',
      '--no-acl',
      archive,
    );
    const restored = new Pool({
      connectionString: databaseUrl(restoredDatabase),
      connectionTimeoutMillis: 3_000,
      statement_timeout: 5_000,
    });
    pools.push(restored);
    assert.deepEqual(await snapshot(restored), baseline);
    const restoreMs = Math.round(performance.now() - restoreStarted);

    const restoredWorker = launch(
      workspace,
      { ...env, DATABASE_URL: databaseUrl(restoredDatabase) },
      workerFile,
    );
    // Removing one retained job forces the replay to exercise Postgres idempotency.
    await (await queue.getJob(warmup.eventId)).remove();
    await post(warmup);
    await waitForJobs([warmup], 'completed');
    const afterReplay = await waitFor(
      'restored outbox publication',
      async () => {
        const state = await snapshot(restored);
        return state.outgoing.every((row) => row.published_at)
          ? state
          : undefined;
      },
    );
    const restoredPublication = afterReplay.outgoing.find(
      (row) => row.source_event_id === pending.eventId,
    );
    assert.deepEqual(
      (await outgoingQueue.getJob(pendingRecord.event.eventId))?.data,
      pendingRecord.event,
    );
    assert.deepEqual(afterReplay, {
      ...baseline,
      outgoing: baseline.outgoing.map((row) =>
        row === pendingRecord
          ? { ...row, published_at: restoredPublication.published_at }
          : row,
      ),
    });
    assert.deepEqual(await snapshot(original), baseline);
    await stop(restoredWorker);
    result = {
      acceptedBeforeAndDuringOutage: events.length,
      activeJobsRecovered: interrupted.length,
      acceptedWhileWorkerOffline: 1,
      persistedOrders: baseline.orders.length,
      persistedReceipts: baseline.receipts.length,
      restoredOutboxRecords: baseline.outgoing.length,
      pendingOutboxPublishedAfterRestore: true,
      workerRecoveryMs: recoveryMs,
      postgresDumpMs: dumpMs,
      postgresArchiveBytes: archiveBytes,
      postgresRestoreAndVerifyMs: restoreMs,
      restoredReplayPreservedAllRows: true,
    };
  } catch (error) {
    for (const app of apps) {
      if (app.output)
        console.error(app.output.trim().split('\n').slice(-8).join('\n'));
    }
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([
      ...apps.map((app) => stop(app)),
      ...pools.map((pool) => pool.end()),
      queue?.close(),
      outgoingQueue?.close(),
    ]);
    cleanup.push(
      ...(await Promise.allSettled(
        containers.map((id) => docker('stop', '-t', '5', id)),
      )),
    );
    await rm(workspace, { recursive: true, force: true });
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    for (const item of cleanup) {
      if (item.status === 'rejected') {
        console.error(`Recovery drill cleanup failed: ${item.reason.message}`);
        process.exitCode = 1;
      }
    }
  }
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
