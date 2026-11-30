import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { context } from '@opentelemetry/api';
import { Job, Queue } from 'bullmq';
import { IngestEventDto } from '../dto/ingest-event.dto';
import { RequestContext } from '../../observability/request-context';
import {
  jobTraceMetadata,
  traceQueueOperation,
} from '../../observability/event-tracing';
import {
  EventAdmissionDecision,
  EventAdmissionPort,
  EventAdmissionUnavailableError,
} from '../application/event-admission.port';
import {
  COMPLETED_RETENTION_SECONDS,
  EVENT_QUEUE_NAME,
  FAILED_RETENTION_SECONDS,
  PROCESS_EVENT_JOB_NAME,
} from './event-queue.constants';

export interface QueuedEventData {
  event: IngestEventDto;
  fingerprint: string;
  requestId?: string;
}

@Injectable()
export class BullMqEventAdmissionAdapter implements EventAdmissionPort {
  constructor(
    @InjectQueue(EVENT_QUEUE_NAME)
    private readonly queue: Queue<QueuedEventData>,
  ) {}

  async admit(
    event: IngestEventDto,
    fingerprint: string,
  ): Promise<EventAdmissionDecision> {
    try {
      const existing = await this.queue.getJob(event.eventId);
      if (existing) {
        return this.classifyAgainstStoredJob(fingerprint, existing);
      }

      const requestId = RequestContext.getRequestId();
      await traceQueueOperation('publish', context.active(), () => {
        const metadata = jobTraceMetadata();
        return this.queue.add(
          PROCESS_EVENT_JOB_NAME,
          { event, fingerprint, ...(requestId ? { requestId } : {}) },
          {
            jobId: event.eventId,
            attempts: 5,
            backoff: { type: 'exponential', delay: 1_000, jitter: 0.5 },
            removeOnComplete: { age: COMPLETED_RETENTION_SECONDS },
            removeOnFail: { age: FAILED_RETENTION_SECONDS },
            ...(metadata ? { telemetry: { metadata } } : {}),
          },
        );
      });

      // Read back the ID after add: simultaneous requests may race, but BullMQ
      // creates at most one job for this queue/jobId pair.
      const persisted = await this.queue.getJob(event.eventId);
      if (!persisted) {
        throw new Error('BullMQ did not return the enqueued event job.');
      }

      const persistedDecision = this.classifyAgainstStoredJob(
        fingerprint,
        persisted,
      );
      // This call observed no earlier record; if a concurrent identical add
      // won the race, both callers still receive the same accepted outcome.
      return persistedDecision === 'duplicate' ? 'accepted' : persistedDecision;
    } catch {
      throw new EventAdmissionUnavailableError();
    }
  }

  private classifyAgainstStoredJob(
    fingerprint: string,
    job: Job<QueuedEventData>,
  ): EventAdmissionDecision {
    if (!job.data || typeof job.data.fingerprint !== 'string') {
      throw new Error('Stored event job has no valid fingerprint.');
    }

    return fingerprint === job.data.fingerprint ? 'duplicate' : 'conflict';
  }
}
