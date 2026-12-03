import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { loadAppConfig } from '../../config/app-config';
import { StructuredLogger } from '../../observability/structured-logger';
import { WorkerMetricsEndpoint } from '../../observability/worker-metrics-endpoint';
import { WorkerMetricsService } from '../../observability/worker-metrics.service';
import { TracingModule } from '../../observability/tracing.module';
import { EVENT_PROCESSOR } from '../application/event-processor.port';
import {
  EVENT_QUEUE_NAME,
  ORDER_EVENTS_QUEUE_NAME,
} from '../queue/event-queue.constants';
import { PostgresModule } from '../../persistence/postgres.module';
import { PostgresEventStore } from '../../persistence/postgres-event-store';
import { EventIngestionWorker } from './event-ingestion.worker';
import { OrderOutboxPublisher } from './order-outbox.publisher';

const redis = loadAppConfig().redis;

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        ...redis,
        maxRetriesPerRequest: null,
        enableOfflineQueue: true,
      },
    }),
    BullModule.registerQueue(
      { name: EVENT_QUEUE_NAME },
      {
        name: ORDER_EVENTS_QUEUE_NAME,
        connection: { ...redis, commandTimeout: 3_000 },
        // The relay retries from Postgres even when Redis is down at startup.
        skipWaitingForReady: true,
        skipVersionCheck: true,
      },
    ),
    PostgresModule,
    TracingModule.forService('hteda-worker'),
  ],
  providers: [
    StructuredLogger,
    EventIngestionWorker,
    OrderOutboxPublisher,
    WorkerMetricsService,
    WorkerMetricsEndpoint,
    { provide: EVENT_PROCESSOR, useExisting: PostgresEventStore },
  ],
})
export class EventsWorkerModule {}
