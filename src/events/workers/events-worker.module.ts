import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { loadAppConfig } from '../../config/app-config';
import { StructuredLogger } from '../../observability/structured-logger';
import { WorkerMetricsEndpoint } from '../../observability/worker-metrics-endpoint';
import { WorkerMetricsService } from '../../observability/worker-metrics.service';
import { TracingModule } from '../../observability/tracing.module';
import { EVENT_PROCESSOR } from '../application/event-processor.port';
import { EVENT_QUEUE_NAME } from '../queue/event-queue.constants';
import { PostgresModule } from '../../persistence/postgres.module';
import { PostgresEventStore } from '../../persistence/postgres-event-store';
import { EventIngestionWorker } from './event-ingestion.worker';

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        ...loadAppConfig().redis,
        maxRetriesPerRequest: null,
        enableOfflineQueue: true,
      },
    }),
    BullModule.registerQueue({ name: EVENT_QUEUE_NAME }),
    PostgresModule,
    TracingModule.forService('hteda-worker'),
  ],
  providers: [
    StructuredLogger,
    EventIngestionWorker,
    WorkerMetricsService,
    WorkerMetricsEndpoint,
    { provide: EVENT_PROCESSOR, useExisting: PostgresEventStore },
  ],
})
export class EventsWorkerModule {}
