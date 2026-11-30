import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { loadAppConfig } from '../../config/app-config';
import { StructuredLogger } from '../../observability/structured-logger';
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
  ],
  providers: [
    StructuredLogger,
    EventIngestionWorker,
    { provide: EVENT_PROCESSOR, useExisting: PostgresEventStore },
  ],
})
export class EventsWorkerModule {}
