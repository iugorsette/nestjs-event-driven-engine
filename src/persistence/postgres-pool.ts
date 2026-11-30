import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { StructuredLogger } from '../observability/structured-logger';

@Injectable()
export class PostgresPool extends Pool implements OnApplicationShutdown {
  constructor() {
    const configuredUrl = process.env.DATABASE_URL;
    const production = process.env.NODE_ENV === 'production';
    if (production && !configuredUrl) {
      throw new Error('DATABASE_URL is required in production.');
    }

    const connectionString =
      configuredUrl ?? 'postgresql://hteda:hteda@127.0.0.1:5432/hteda';
    let url: URL;
    try {
      url = new URL(connectionString);
    } catch {
      throw new Error('DATABASE_URL must be a valid Postgres URL.');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
      throw new Error('DATABASE_URL must be a valid Postgres URL.');
    }
    if (
      production &&
      (url.searchParams.get('sslmode') !== 'verify-full' ||
        url.searchParams.getAll('sslmode').length !== 1 ||
        url.searchParams.has('uselibpqcompat'))
    ) {
      throw new Error(
        'DATABASE_URL must use sslmode=verify-full in production.',
      );
    }

    super({
      connectionString,
      connectionTimeoutMillis: 3_000,
      statement_timeout: 5_000,
    });
    const logger = new StructuredLogger();
    this.on('error', (error) => {
      logger.error({
        event: 'postgres.idle_client.error',
        errorType: error.name,
      });
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.end();
  }
}
