import {
  Context,
  context,
  defaultTextMapGetter,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { ServerResponse } from 'node:http';
import { EVENT_QUEUE_NAME } from '../events/queue/event-queue.constants';

const tracer = trace.getTracer('hteda');
const jobPropagator = new W3CTraceContextPropagator();

export function traceIngestionRequest(
  response: ServerResponse,
  run: () => void,
): void {
  tracer.startActiveSpan(
    'POST /events',
    {
      kind: SpanKind.SERVER,
      attributes: { 'http.request.method': 'POST', 'http.route': '/events' },
    },
    ROOT_CONTEXT,
    (span) => {
      if (span.isRecording()) {
        response.once('close', () => {
          if (response.headersSent)
            span.setAttribute('http.response.status_code', response.statusCode);
          if (!response.writableFinished || response.statusCode >= 500) {
            span.setStatus({ code: SpanStatusCode.ERROR });
          }
          span.end();
        });
      }
      run();
    },
  );
}

export function jobTraceMetadata(): string | undefined {
  const carrier: Record<string, string> = {};
  jobPropagator.inject(context.active(), carrier, defaultTextMapSetter);
  return carrier.traceparent;
}

export function extractJobTrace(metadata: unknown): Context {
  if (typeof metadata !== 'string' || metadata.length > 256)
    return ROOT_CONTEXT;
  return jobPropagator.extract(
    ROOT_CONTEXT,
    { traceparent: metadata },
    defaultTextMapGetter,
  );
}

export function traceQueueOperation<T>(
  operation: 'publish' | 'process',
  parent: Context,
  run: () => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(
    `${EVENT_QUEUE_NAME} ${operation}`,
    {
      kind: operation === 'publish' ? SpanKind.PRODUCER : SpanKind.CONSUMER,
      attributes: {
        'messaging.system': 'bullmq',
        'messaging.destination.name': EVENT_QUEUE_NAME,
        'messaging.operation.name': operation,
        'messaging.operation.type':
          operation === 'publish' ? 'send' : 'process',
      },
    },
    parent,
    async (span) => {
      try {
        return await run();
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}
