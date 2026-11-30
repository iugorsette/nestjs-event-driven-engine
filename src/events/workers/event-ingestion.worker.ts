import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { BeforeApplicationShutdown, Inject, Injectable } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { plainToInstance } from 'class-transformer';
import { isUUID, validate } from 'class-validator';
import { loadAppConfig } from '../../config/app-config';
import {
  EventProcessorPort,
  EVENT_PROCESSOR,
  PermanentEventError,
} from '../application/event-processor.port';
import { IngestEventDto } from '../dto/ingest-event.dto';
import { fingerprintEvent } from '../event-fingerprint';
import { StructuredLogger } from '../../observability/structured-logger';
import { RequestContext } from '../../observability/request-context';
import {
  extractJobTrace,
  traceQueueOperation,
} from '../../observability/event-tracing';
import {
  AttemptOutcome,
  WorkerMetricsService,
} from '../../observability/worker-metrics.service';
import {
  EVENT_QUEUE_NAME,
  PROCESS_EVENT_JOB_NAME,
} from '../queue/event-queue.constants';
import { QueuedEventData } from '../queue/bullmq-event-admission.adapter';

const concurrency = loadAppConfig().workerConcurrency;

@Processor(EVENT_QUEUE_NAME, { concurrency })
@Injectable()
export class EventIngestionWorker
  extends WorkerHost
  implements BeforeApplicationShutdown
{
  constructor(
    @Inject(EVENT_PROCESSOR)
    private readonly eventProcessor: EventProcessorPort,
    private readonly logger: StructuredLogger,
    private readonly metrics: WorkerMetricsService,
  ) {
    super();
    this.metrics.setConcurrency(concurrency);
  }

  async process(job: Job<QueuedEventData>): Promise<{ eventId: string }> {
    const requestId = job.data?.requestId;
    return RequestContext.run(
      isRequestId(requestId) ? requestId : undefined,
      () =>
        traceQueueOperation(
          'process',
          extractJobTrace(job.opts.telemetry?.metadata),
          () => this.processAttempt(job),
        ),
    );
  }

  @OnWorkerEvent('stalled')
  onStalled(): void {
    this.metrics.recordStall();
  }

  private async processAttempt(
    job: Job<QueuedEventData>,
  ): Promise<{ eventId: string }> {
    const finish = this.metrics.beginAttempt(
      job.attemptsStarted > 1 || job.attemptsMade > 0,
    );
    let outcome: AttemptOutcome = 'completed';
    let event: IngestEventDto | undefined;

    try {
      event = await this.parseJob(job);
      const result = await this.eventProcessor.process(event);
      if (event.eventType === 'order.created' && result.effectPersisted) {
        this.metrics.recordOrderCommit(job.timestamp);
      }
      this.logger.log({
        event: 'event.processing.completed',
        eventId: event.eventId,
        eventType: event.eventType,
        jobId: job.id,
        attempt: job.attemptsMade + 1,
      });
      return { eventId: event.eventId };
    } catch (failure) {
      const error =
        failure instanceof PermanentEventError
          ? new UnrecoverableError(failure.message)
          : failure;
      const retryable = !(error instanceof UnrecoverableError);
      outcome = retryable ? 'retryable_error' : 'permanent_error';
      this.logger.error({
        event: 'event.processing.failed',
        eventId: event?.eventId ?? job.id,
        ...(event ? { eventType: event.eventType } : {}),
        jobId: job.id,
        attempt: job.attemptsMade + 1,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        retryable,
      });
      throw error instanceof Error
        ? error
        : new Error('Event processing failed.');
    } finally {
      finish(outcome);
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker.close();
  }

  private async parseJob(job: Job<QueuedEventData>): Promise<IngestEventDto> {
    const data: unknown = job.data;
    if (
      job.name !== PROCESS_EVENT_JOB_NAME ||
      data === null ||
      typeof data !== 'object' ||
      Array.isArray(data)
    ) {
      throw new UnrecoverableError('Invalid event job envelope.');
    }

    const record = data as Record<string, unknown>;
    const allowedKeys = ['event', 'fingerprint', 'requestId'];
    if (
      Object.keys(record).some((key) => !allowedKeys.includes(key)) ||
      typeof record.fingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/.test(record.fingerprint) ||
      (record.requestId !== undefined && !isRequestId(record.requestId)) ||
      record.event === null ||
      typeof record.event !== 'object' ||
      Array.isArray(record.event)
    ) {
      throw new UnrecoverableError('Invalid event job envelope.');
    }

    const event = plainToInstance(IngestEventDto, record.event);
    const errors = await validate(event, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errors.length > 0 || fingerprintEvent(event) !== record.fingerprint) {
      throw new UnrecoverableError('Invalid event job payload.');
    }

    return event;
  }
}

function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && isUUID(value, '4');
}
