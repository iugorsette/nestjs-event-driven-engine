import { Module } from '@nestjs/common';
import { PostgresEventStore } from './postgres-event-store';
import { PostgresPool } from './postgres-pool';

@Module({
  providers: [PostgresPool, PostgresEventStore],
  exports: [PostgresEventStore],
})
export class PostgresModule {}
