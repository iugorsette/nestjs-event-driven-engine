require('dotenv/config');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Queue, QueueEvents } = require('bullmq');
const { loadAppConfig } = require('../dist/config/app-config');
const {
  EVENT_QUEUE_NAME,
} = require('../dist/events/queue/event-queue.constants');

const states = ['waiting', 'active', 'delayed', 'paused', 'prioritized'];

function positiveInteger(name, fallback, max) {
  const raw = process.env[name] ?? String(fallback);
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > max
  ) {
    throw new Error(`${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function p95(values) {
  if (!values.length) return null;
  return (
    Math.round(
      values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] * 100,
    ) / 100
  );
}

function perSecond(count, durationMs) {
  return durationMs > 0 ? Math.round((count * 100_000) / durationMs) / 100 : 0;
}

async function sample(queue) {
  const redis = await queue.client;
  const [counts, waiting, memory] = await Promise.all([
    queue.getJobCounts(...states),
    queue.getWaiting(0, 0),
    redis.info('memory'),
  ]);
  const [oldest] = waiting;
  return {
    backlog: states.reduce((total, state) => total + (counts[state] ?? 0), 0),
    waitingAgeMs: oldest ? Math.max(0, Date.now() - oldest.timestamp) : 0,
    redisBytes: Number(/^used_memory:(\d+)/m.exec(memory)?.[1]),
  };
}

async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Use an isolated benchmark stack.');
  const { ingestApiKey, port, redis } = loadAppConfig();
  if (!ingestApiKey) throw new Error('INGEST_API_KEY is required.');
  const total = positiveInteger('BENCH_EVENTS', 1_000, 100_000);
  const targetRps =
    process.env.BENCH_TARGET_RPS === undefined
      ? undefined
      : positiveInteger('BENCH_TARGET_RPS', 1, 100_000);
  const concurrency = Math.min(
    total,
    positiveInteger('BENCH_CONCURRENCY', 25, 1_000),
  );
  const timeoutMs = positiveInteger('BENCH_DRAIN_TIMEOUT_MS', 30_000, 600_000);
  const url = new URL(
    '/events',
    process.env.BENCH_BASE_URL ?? `http://127.0.0.1:${port}`,
  );
  const queue = new Queue(EVENT_QUEUE_NAME, { connection: redis });
  const events = new QueueEvents(EVENT_QUEUE_NAME, {
    connection: {
      ...redis,
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
    },
  });
  const jobs = new Map();
  const statuses = {};
  const controller = new AbortController();
  let sampling;
  let samplerError;
  let streamError;
  let next = 0;

  for (const status of ['completed', 'failed']) {
    events.on(status, ({ jobId }) => {
      const job = jobs.get(jobId);
      if (job) {
        job.finished = performance.now();
        job.terminal = status;
      }
    });
  }
  events.on('error', (error) => {
    streamError = error;
  });

  async function send(started) {
    while (next < total) {
      const scheduled = targetRps && started + (next * 1_000) / targetRps;
      next += 1;
      if (scheduled !== undefined) {
        const waitMs = Math.ceil(scheduled - performance.now());
        if (waitMs > 0) await delay(waitMs);
      }
      const eventId = randomUUID();
      const job = { started: performance.now() };
      if (scheduled !== undefined)
        job.dispatchLagMs = Math.max(0, job.started - scheduled);
      jobs.set(eventId, job);
      let status = 'network_error';
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ingestApiKey}`,
            'content-type': 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({
            eventId,
            eventType: 'order.created',
            schemaVersion: 1,
            occurredAt: new Date().toISOString(),
            payload: { orderId: `bench-${eventId}`, totalCents: 4200 },
          }),
        });
        status = String(response.status);
        await response.arrayBuffer();
      } catch {
        status = 'network_error';
      }
      job.admissionMs = performance.now() - job.started;
      job.accepted = status === '202';
      statuses[status] = (statuses[status] ?? 0) + 1;
    }
  }

  try {
    await events.waitUntilReady();
    const baseline = await sample(queue);
    if (baseline.backlog > 0)
      throw new Error('Start the benchmark with an empty backlog.');
    const peak = { ...baseline };
    function observe(snapshot) {
      peak.backlog = Math.max(peak.backlog, snapshot.backlog);
      peak.waitingAgeMs = Math.max(peak.waitingAgeMs, snapshot.waitingAgeMs);
      peak.redisBytes = Math.max(peak.redisBytes, snapshot.redisBytes);
    }
    sampling = (async () => {
      while (!controller.signal.aborted) {
        observe(await sample(queue));
        await delay(100, undefined, { signal: controller.signal });
      }
    })().catch((error) => {
      if (error.name !== 'AbortError') samplerError = error;
    });

    const started = performance.now();
    await Promise.all(Array.from({ length: concurrency }, () => send(started)));
    const admissionDuration = performance.now() - started;
    const accepted = [...jobs.values()].filter((job) => job.accepted);
    const drainDeadline = performance.now() + timeoutMs;
    let pending = accepted.filter((job) => !job.terminal);
    while (
      pending.length &&
      performance.now() < drainDeadline &&
      !streamError
    ) {
      await delay(50);
      pending = pending.filter((job) => !job.terminal);
    }
    const completed = accepted.filter((job) => job.terminal === 'completed');
    const lastCompletion = completed.reduce(
      (last, job) => Math.max(last, job.finished),
      started,
    );
    const final = await sample(queue);
    observe(final);
    console.log(
      JSON.stringify(
        {
          sent: total,
          concurrency,
          ...(targetRps && {
            targetRps,
            p95DispatchLagMs: p95(
              [...jobs.values()].map((job) => job.dispatchLagMs),
            ),
          }),
          statuses,
          accepted: accepted.length,
          completed: completed.length,
          failed: accepted.length - completed.length - pending.length,
          pending: pending.length,
          acceptedPerSecond: perSecond(accepted.length, admissionDuration),
          completedPerSecond: perSecond(
            completed.length,
            lastCompletion - started,
          ),
          p95AcceptedHttpMs: p95(accepted.map((job) => job.admissionMs)),
          p95EndToEndMs: p95(
            completed.map((job) => job.finished - job.started),
          ),
          peakBacklog: peak.backlog,
          oldestWaitingMs: peak.waitingAgeMs,
          redisBaselineBytes: baseline.redisBytes,
          redisPeakBytes: peak.redisBytes,
          redisFinalBytes: final.redisBytes,
        },
        null,
        2,
      ),
    );
    if (streamError || samplerError) throw streamError ?? samplerError;
    if (completed.length !== total) process.exitCode = 1;
  } finally {
    controller.abort();
    await sampling;
    await Promise.all([events.close(), queue.close()]);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
