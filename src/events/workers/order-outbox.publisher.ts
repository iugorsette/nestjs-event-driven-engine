import { InjectQueue } from '@nestjs/bullmq';
import {
  BeforeApplicationShutdown,
  Injectable,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { StructuredLogger } from '../../observability/structured-logger';
import { PostgresPool } from '../../persistence/postgres-pool';
import { IngestEventDto } from '../dto/ingest-event.dto';
import {
  COMPLETED_RETENTION_SECONDS,
  FAILED_RETENTION_SECONDS,
  ORDER_EVENTS_QUEUE_NAME,
} from '../queue/event-queue.constants';

@Injectable()
export class OrderOutboxPublisher
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly shutdown = new AbortController();
  private polling?: Promise<void>;

  constructor(
    private readonly pool: PostgresPool,
    @InjectQueue(ORDER_EVENTS_QUEUE_NAME)
    private readonly queue: Queue<IngestEventDto>,
    private readonly logger: StructuredLogger,
  ) {}

  onApplicationBootstrap(): void {
    this.polling = this.poll(this.shutdown.signal);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.shutdown.abort();
    await this.polling;
  }

  private async poll(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let waitMs = 250;
      try {
        if (await this.publishNext()) continue;
      } catch (error) {
        waitMs = 5_000;
        this.logger.error({
          event: 'outbox.poll.failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      await delay(waitMs, undefined, { signal }).catch(() => undefined);
    }
  }

  private async publishNext(): Promise<boolean> {
    const claimToken = randomUUID();
    // Claim in one statement so Redis calls never hold Postgres locks.
    const result = await this.pool.query<{ event: IngestEventDto }>(
      `update event_outbox
       set claim_token = $1, next_attempt_at = now() + interval '30 seconds'
       where event_id = (
         select event_id from event_outbox
         where published_at is null and next_attempt_at <= now()
         order by next_attempt_at, event_id
         limit 1 for update skip locked
       )
       returning event`,
      [claimToken],
    );
    const event = result.rows[0]?.event;
    if (!event) return false;

    try {
      await this.queue.add(event.eventType, event, {
        jobId: event.eventId,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000, jitter: 0.5 },
        removeOnComplete: { age: COMPLETED_RETENTION_SECONDS },
        removeOnFail: { age: FAILED_RETENTION_SECONDS },
      });
      await this.pool.query(
        `update event_outbox set published_at = now(), claim_token = null
         where event_id = $1 and claim_token = $2`,
        [event.eventId, claimToken],
      );
    } catch (error) {
      this.logger.warn({
        event: 'outbox.publish.retry',
        eventId: event.eventId,
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      await this.pool.query(
        `update event_outbox
         set claim_token = null, next_attempt_at = now() + interval '5 seconds'
         where event_id = $1 and claim_token = $2`,
        [event.eventId, claimToken],
      );
      return false;
    }
    return true;
  }
}
