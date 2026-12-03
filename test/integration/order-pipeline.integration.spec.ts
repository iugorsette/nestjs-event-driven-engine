import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import {
  AlwaysOnSampler,
  InMemorySpanExporter,
  NodeTracerProvider,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-node';
import { Queue } from 'bullmq';
import { PermanentEventError } from '../../src/events/application/event-processor.port';
import { IngestEventDto } from '../../src/events/dto/ingest-event.dto';
import { fingerprintEvent } from '../../src/events/event-fingerprint';
import {
  EVENT_QUEUE_NAME,
  ORDER_EVENTS_QUEUE_NAME,
  PROCESS_EVENT_JOB_NAME,
} from '../../src/events/queue/event-queue.constants';
import { RequestContext } from '../../src/observability/request-context';
import { WorkerMetricsEndpoint } from '../../src/observability/worker-metrics-endpoint';
import { migrate } from '../../src/persistence/migrate';
import { PostgresEventStore } from '../../src/persistence/postgres-event-store';
import { PostgresPool } from '../../src/persistence/postgres-pool';

const apiKey = 'order-pipeline-producer-test-key-0001';
const metricsToken = 'order-pipeline-metrics-test-token-0001';
const untrustedTraceId = '4bf92f3577b34da6a3ce929d0e0e4736';
const exec = promisify(execFile);

describe('order projection with the real API, BullMQ worker and Postgres', () => {
  let app: INestApplication | undefined;
  let worker: INestApplicationContext | undefined;
  let pool: PostgresPool | undefined;
  let queue: Queue | undefined;
  let outgoingQueue: Queue<IngestEventDto> | undefined;
  let baseUrl: string;
  let workerMetricsUrl: string;
  const spanExporter = new InMemorySpanExporter();
  const tracing = new NodeTracerProvider({
    sampler: new AlwaysOnSampler(),
    spanProcessors: [new SimpleSpanProcessor(spanExporter)],
  });
  const eventIds: string[] = [];
  const attemptRequestIds = new Map<string, Array<string | undefined>>();
  let failAfterCommit: string | undefined;
  let failBeforeCommit: string | undefined;
  let rejectUntilRedrive: string | undefined;

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.INGEST_API_KEY = apiKey;
    process.env.METRICS_BEARER_TOKEN = metricsToken;
    delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
    tracing.register({ propagator: null });
    pool = new PostgresPool();
    await migrate(pool);

    const { createApp } = await import('../../src/create-app');
    const { loadAppConfig } = await import('../../src/config/app-config');
    const { EventsWorkerModule } =
      await import('../../src/events/workers/events-worker.module');
    app = await createApp(loadAppConfig(), false);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    queue = app.get(getQueueToken(EVENT_QUEUE_NAME));
    worker = await NestFactory.createApplicationContext(EventsWorkerModule, {
      logger: false,
    });
    outgoingQueue = worker.get(getQueueToken(ORDER_EVENTS_QUEUE_NAME));
    const workerPort = await worker.get(WorkerMetricsEndpoint).listen({
      host: '127.0.0.1',
      port: 0,
      token: metricsToken,
    });
    workerMetricsUrl = `http://127.0.0.1:${workerPort}/metrics`;
    const store = worker.get(PostgresEventStore);
    const processEvent = store.process.bind(store);
    store.process = async (event) => {
      const requestIds = attemptRequestIds.get(event.eventId) ?? [];
      requestIds.push(RequestContext.getRequestId());
      attemptRequestIds.set(event.eventId, requestIds);
      if (event.eventId === rejectUntilRedrive)
        throw new PermanentEventError('Simulated permanent failure.');
      if (event.eventId === failBeforeCommit) {
        failBeforeCommit = undefined;
        throw new Error('Simulated failure before opening the transaction.');
      }
      const result = await processEvent(event);
      if (event.eventId === failAfterCommit) {
        failAfterCommit = undefined;
        throw new Error(
          'Simulated failure after commit and before BullMQ acknowledgement.',
        );
      }
      return result;
    };
  });

  after(async () => {
    try {
      await worker?.close();
      const outbox = await pool?.query<{ event_id: string }>(
        'delete from event_outbox where source_event_id = any($1::text[]) returning event_id',
        [eventIds],
      );
      if (queue && outbox) {
        const cleanupQueue = new Queue(ORDER_EVENTS_QUEUE_NAME, {
          connection: queue.opts.connection,
        });
        try {
          for (const row of outbox.rows) {
            await (await cleanupQueue.getJob(row.event_id))?.remove();
          }
        } finally {
          await cleanupQueue.close();
        }
      }
      for (const eventId of eventIds) {
        await (await queue?.getJob(eventId))?.remove();
      }
      await pool?.query(
        'delete from order_projection where event_id = any($1::text[])',
        [eventIds],
      );
      await pool?.query(
        'delete from processed_events where event_id = any($1::text[])',
        [eventIds],
      );
    } finally {
      await app?.close();
      await pool?.end();
      await tracing.shutdown();
      context.disable();
      trace.disable();
    }
  });

  function orderEvent(orderId = `order-${randomUUID()}`): IngestEventDto {
    const eventId = randomUUID();
    eventIds.push(eventId);
    return {
      eventId,
      eventType: 'order.created',
      schemaVersion: 1,
      occurredAt: new Date().toISOString(),
      payload: { orderId, totalCents: 4200 },
    };
  }

  function post(event: IngestEventDto) {
    return fetch(`${baseUrl}/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        traceparent: `00-${untrustedTraceId}-00f067aa0ba902b7-01`,
      },
      body: JSON.stringify(event),
    });
  }

  async function waitForJob(eventId: string, state: 'completed' | 'failed') {
    for (let attempt = 0; attempt < 160; attempt += 1) {
      const job = await queue?.getJob(eventId);
      if (job && (await job.getState()) === state) return job;
      await delay(50);
    }
    throw new Error(`Job did not become ${state}: ${eventId}`);
  }

  async function scrapeWorkerMetrics() {
    const response = await fetch(workerMetricsUrl, {
      headers: { authorization: `Bearer ${metricsToken}` },
    });
    assert.equal(response.status, 200);
    return response.text();
  }

  it('survives redelivery after commit, exposes the projection and counts admissions', async () => {
    const event = orderEvent();
    failAfterCommit = event.eventId;
    const accepted = await post(event);
    assert.equal(accepted.status, 202);
    const requestId = accepted.headers.get('x-request-id');
    assert.ok(requestId);
    assert.equal((await post(event)).status, 202);
    assert.equal(
      (await post({ ...event, payload: { ...event.payload, totalCents: 1 } }))
        .status,
      409,
    );
    const job = await waitForJob(event.eventId, 'completed');
    assert.equal(job.attemptsMade, 2);
    assert.equal(job.data.requestId, requestId);
    assert.deepEqual(attemptRequestIds.get(event.eventId), [
      requestId,
      requestId,
    ]);
    assert.deepEqual(job.opts.removeOnComplete, { age: 604800 });
    assert.deepEqual(job.opts.removeOnFail, { age: 2592000 });
    await tracing.forceFlush();
    const metadata = job.opts.telemetry?.metadata ?? '';
    const propagated = /^00-([a-f0-9]{32})-([a-f0-9]{16})-01$/.exec(metadata);
    assert.ok(propagated);
    const [, traceId, publishSpanId] = propagated;
    assert.notEqual(traceId, untrustedTraceId);
    const spans = spanExporter
      .getFinishedSpans()
      .filter((span) => span.spanContext().traceId === traceId);
    const http = spans.find((span) => span.kind === SpanKind.SERVER);
    const publish = spans.find((span) => span.kind === SpanKind.PRODUCER);
    assert.ok(http);
    assert.ok(publish);
    assert.equal(http.name, 'POST /events');
    assert.equal(http.attributes['http.response.status_code'], 202);
    assert.equal(http.parentSpanContext, undefined);
    assert.equal(publish.parentSpanContext?.spanId, http.spanContext().spanId);
    assert.equal(publish.spanContext().spanId, publishSpanId);
    const attempts = spans.filter((span) => span.kind === SpanKind.CONSUMER);
    assert.equal(attempts.length, 2);
    assert.ok(
      attempts.every(
        (span) => span.parentSpanContext?.spanId === publishSpanId,
      ),
    );
    assert.deepEqual(attempts.map((span) => span.status.code).sort(), [
      SpanStatusCode.UNSET,
      SpanStatusCode.ERROR,
    ]);
    const serializedAttributes = JSON.stringify(
      spans.map((span) => span.attributes),
    );
    assert.ok(!serializedAttributes.includes(apiKey));
    assert.ok(!serializedAttributes.includes(String(event.payload.orderId)));

    const orderUrl = `${baseUrl}/orders/${event.payload.orderId}`;
    assert.equal((await fetch(orderUrl)).status, 401);
    const order = await fetch(orderUrl, {
      headers: { authorization: `Bearer ${apiKey}` },
    });
    assert.equal(order.status, 200);
    assert.deepEqual(await order.json(), {
      ...event.payload,
      eventId: event.eventId,
      occurredAt: event.occurredAt,
    });

    const durableState = await pool?.query(
      `select
        (select count(*)::int from processed_events where event_id = $1) as receipts,
        (select count(*)::int from order_projection where event_id = $1) as orders,
        (select count(*)::int from event_outbox where source_event_id = $1) as outgoing`,
      [event.eventId],
    );
    assert.deepEqual(durableState?.rows[0], {
      receipts: 1,
      orders: 1,
      outgoing: 1,
    });

    const scrape = await fetch(`${baseUrl}/metrics`, {
      headers: { authorization: `Bearer ${metricsToken}` },
    });
    assert.equal(scrape.status, 200);
    const exposition = await scrape.text();
    for (const outcome of ['accepted', 'duplicate', 'conflict']) {
      assert.match(
        exposition,
        new RegExp(`hteda_event_admissions_total\\{outcome="${outcome}"\\} 1`),
      );
    }

    const conflictingOrder = orderEvent(String(event.payload.orderId));
    assert.equal((await post(conflictingOrder)).status, 202);
    assert.equal(
      (await waitForJob(conflictingOrder.eventId, 'failed')).attemptsMade,
      1,
    );
    const rolledBack = await pool?.query(
      `select 1 from processed_events where event_id = $1
       union all select 1 from event_outbox where source_event_id = $1`,
      [conflictingOrder.eventId],
    );
    assert.equal(rolledBack?.rowCount, 0);

    assert.equal((await fetch(workerMetricsUrl)).status, 401);
    const workerExposition = await scrapeWorkerMetrics();
    for (const outcome of ['completed', 'retryable_error', 'permanent_error']) {
      assert.match(
        workerExposition,
        new RegExp(
          `hteda_worker_attempts_total\\{outcome="${outcome}"\\} 1\\n`,
        ),
      );
      assert.match(
        workerExposition,
        new RegExp(
          `hteda_worker_attempt_duration_seconds_count\\{outcome="${outcome}"\\} 1\\n`,
        ),
      );
    }
    assert.match(workerExposition, /hteda_worker_retry_attempts_total 1\n/);
    assert.match(workerExposition, /hteda_worker_active_attempts 0\n/);
    assert.match(
      workerExposition,
      /hteda_order_enqueue_to_commit_seconds_count 0\n/,
    );
    assert.doesNotMatch(workerExposition, new RegExp(requestId));
  });

  it('measures the original waiting time on a legacy job once across retry and replay', async () => {
    const event = orderEvent();
    failBeforeCommit = event.eventId;
    assert.ok(queue);
    await queue.add(
      PROCESS_EVENT_JOB_NAME,
      { event, fingerprint: fingerprintEvent(event) },
      {
        jobId: event.eventId,
        timestamp: Date.now() - 10_000,
        attempts: 2,
      },
    );
    const job = await waitForJob(event.eventId, 'completed');
    assert.equal(job.attemptsMade, 2);
    assert.equal(job.opts.telemetry, undefined);
    assert.deepEqual(attemptRequestIds.get(event.eventId), [
      undefined,
      undefined,
    ]);
    const first = await scrapeWorkerMetrics();
    assert.match(first, /hteda_order_enqueue_to_commit_seconds_count 1\n/);
    assert.match(
      first,
      /hteda_order_enqueue_to_commit_seconds_bucket\{le="5"\} 0\n/,
    );

    await job.remove();
    assert.equal((await post(event)).status, 202);
    await waitForJob(event.eventId, 'completed');
    assert.match(
      await scrapeWorkerMetrics(),
      /hteda_order_enqueue_to_commit_seconds_count 1\n/,
    );
  });

  it('records a future job timestamp without treating it as a fast commit', async () => {
    const event = orderEvent();
    assert.ok(queue);
    await queue.add(
      PROCESS_EVENT_JOB_NAME,
      { event, fingerprint: fingerprintEvent(event) },
      { jobId: event.eventId, timestamp: Date.now() + 60_000 },
    );
    await waitForJob(event.eventId, 'completed');
    const metrics = await scrapeWorkerMetrics();
    assert.match(metrics, /hteda_order_enqueue_to_commit_seconds_count 1\n/);
    assert.match(
      metrics,
      /hteda_order_enqueue_to_commit_invalid_timestamp_total 1\n/,
    );
  });

  it('lists a permanent failure and redrives it with an audit trail', async () => {
    const event = orderEvent();
    rejectUntilRedrive = event.eventId;
    assert.equal((await post(event)).status, 202);
    assert.equal((await waitForJob(event.eventId, 'failed')).attemptsMade, 1);
    const cli = resolve(__dirname, '../../src/events/queue/queue-ops.js');
    const failed = await exec(process.execPath, [cli, 'failed']);
    assert.ok(
      JSON.parse(failed.stdout).some(
        (item: { jobId: string }) => item.jobId === event.eventId,
      ),
    );

    rejectUntilRedrive = undefined;
    const result = await exec(process.execPath, [
      cli,
      'redrive',
      event.eventId,
      'Simulated incident resolved',
    ]);
    assert.match(result.stdout, /queue\.redrive\.accepted/);
    assert.equal(
      (await waitForJob(event.eventId, 'completed')).attemptsMade,
      1,
    );
    const audit = await queue?.getJobLogs(event.eventId);
    assert.match(audit?.logs[0] ?? '', /Simulated incident resolved/);
  });

  it('keeps the original projection after the Redis job is removed', async () => {
    const event = orderEvent();
    assert.equal((await post(event)).status, 202);
    await (await waitForJob(event.eventId, 'completed')).remove();

    assert.equal((await post(event)).status, 202);
    await (await waitForJob(event.eventId, 'completed')).remove();

    const changedEvent = {
      ...event,
      payload: { ...event.payload, totalCents: 23 },
    };
    assert.equal((await post(changedEvent)).status, 202);
    const conflict = await waitForJob(event.eventId, 'failed');
    assert.equal(conflict.attemptsMade, 1);
    assert.equal(
      conflict.failedReason,
      'Event ID already processed with different content.',
    );

    const stored = await pool?.query(
      'select total_cents::text from order_projection where event_id = $1',
      [event.eventId],
    );
    assert.deepEqual(stored?.rows, [{ total_cents: '4200' }]);
  });

  it('retries outgoing publication with the same ID after broker errors', async () => {
    assert.ok(outgoingQueue);
    assert.ok(pool);
    const source = orderEvent();
    const attempts: string[] = [];
    const add = outgoingQueue.add.bind(outgoingQueue);
    outgoingQueue.add = async (name, event, options) => {
      if (event.payload.sourceEventId !== source.eventId) {
        return add(name, event, options);
      }
      attempts.push(event.eventId);
      if (attempts.length === 1) throw new Error('Broker unavailable.');
      const job = await add(name, event, options);
      if (attempts.length === 2) throw new Error('Broker acknowledgement lost.');
      return job;
    };

    try {
      assert.equal((await post(source)).status, 202);
      await waitForJob(source.eventId, 'completed');
      const pending = await pool.query<{
        event_id: string;
        published_at: Date | null;
      }>(
        'select event_id, published_at from event_outbox where source_event_id = $1',
        [source.eventId],
      );
      const record = pending.rows[0];
      assert.ok(record);
      assert.equal(record.published_at, null);
      assert.equal(await outgoingQueue.getJob(record.event_id), undefined);

      const deadline = Date.now() + 16_000;
      let publishedAt: Date | null = null;
      while (!publishedAt && Date.now() < deadline) {
        const published = await pool.query<{ published_at: Date | null }>(
          'select published_at from event_outbox where event_id = $1',
          [record.event_id],
        );
        publishedAt = published.rows[0].published_at;
        if (!publishedAt) await delay(100);
      }

      assert.ok(publishedAt);
      assert.deepEqual(attempts, Array(3).fill(record.event_id));
      const outgoing = await outgoingQueue.getJob(record.event_id);
      assert.ok(outgoing);
      assert.equal(outgoing.name, 'order.projected');
      assert.equal(outgoing.data.eventId, record.event_id);
      assert.equal(outgoing.data.eventType, 'order.projected');
      assert.equal(outgoing.data.schemaVersion, 1);
      assert.deepEqual(outgoing.data.payload, {
        ...source.payload,
        sourceEventId: source.eventId,
      });
    } finally {
      outgoingQueue.add = add;
    }
  });
});
