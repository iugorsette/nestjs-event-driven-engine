import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { loadAppConfig, loadWorkerMetricsConfig } from './config/app-config';
import { EventsWorkerModule } from './events/workers/events-worker.module';
import { StructuredLogger } from './observability/structured-logger';
import { WorkerMetricsEndpoint } from './observability/worker-metrics-endpoint';

async function bootstrapWorker(): Promise<void> {
  const config = loadWorkerMetricsConfig();
  const app = await NestFactory.createApplicationContext(EventsWorkerModule);
  try {
    const logger = app.get(StructuredLogger);
    app.useLogger(logger);
    const metricsPort =
      config && (await app.get(WorkerMetricsEndpoint).listen(config));
    app.enableShutdownHooks();
    logger.log({
      event: 'worker.started',
      concurrency: loadAppConfig().workerConcurrency,
      ...(metricsPort ? { metricsPort } : {}),
    });
  } catch (error) {
    await app.close();
    throw error;
  }
}

void bootstrapWorker().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : 'Unknown startup error';
  process.stderr.write(
    `${JSON.stringify({ event: 'worker.startup.failed', message })}\n`,
  );
  process.exitCode = 1;
});
