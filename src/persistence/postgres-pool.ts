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

    const connectionString = configuredUrl ?? localDatabaseUrl();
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

function localDatabaseUrl(): string {
  const rawPort = process.env.POSTGRES_HOST_PORT || '15432';
  const port = Number(rawPort);
  if (
    !/^\d+$/.test(rawPort) ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error(
      'POSTGRES_HOST_PORT must be an integer between 1 and 65535.',
    );
  }
  return `postgresql://hteda:hteda@127.0.0.1:${port}/hteda`;
}
