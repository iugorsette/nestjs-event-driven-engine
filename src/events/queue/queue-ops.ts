import 'dotenv/config';
import { Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import { loadAppConfig } from '../../config/app-config';
import {
  COMPLETED_RETENTION_SECONDS,
  EVENT_QUEUE_NAME,
  FAILED_RETENTION_SECONDS,
} from './event-queue.constants';

const CLEAN_BATCH_SIZE = 1_000;

async function main(): Promise<void> {
  const [command, eventId, reason, ...extra] = process.argv.slice(2);
  const redrive =
    command === 'redrive' &&
    eventId &&
    isUUID(eventId, '4') &&
    reason?.trim() &&
    reason.length <= 256 &&
    extra.length === 0;
  const readOrClean = (command === 'failed' || command === 'prune') && !eventId;
  if (!redrive && !readOrClean) {
    throw new Error(
      'Usage: queue:ops -- failed | prune | redrive <eventId> "<reason>"',
    );
  }

  const queue = new Queue(EVENT_QUEUE_NAME, {
    connection: { ...loadAppConfig().redis, retryStrategy: () => null },
  });
  try {
    await queue.waitUntilReady();
    if (command === 'failed') {
      const jobs = await queue.getFailed(0, 49);
      console.log(
        JSON.stringify(
          jobs.map((job) => ({
            jobId: job.id,
            attempts: job.attemptsMade,
            finishedAt: job.finishedOn,
            reason: job.failedReason,
          })),
        ),
      );
    } else if (command === 'prune') {
      const completed = await queue.clean(
        COMPLETED_RETENTION_SECONDS * 1_000,
        CLEAN_BATCH_SIZE,
        'completed',
      );
      const failed = await queue.clean(
        FAILED_RETENTION_SECONDS * 1_000,
        CLEAN_BATCH_SIZE,
        'failed',
      );
      console.log(
        JSON.stringify({
          event: 'queue.pruned',
          completed: completed.length,
          failed: failed.length,
        }),
      );
    } else {
      const job = await queue.getJob(eventId);
      if (!job || !(await job.isFailed()))
        throw new Error('Job is not in the failed set.');
      const audit = { jobId: eventId, reason, at: new Date().toISOString() };
      await job.log(
        JSON.stringify({ event: 'queue.redrive.requested', ...audit }),
      );
      await job.retry('failed', {
        resetAttemptsMade: true,
        resetAttemptsStarted: true,
      });
      console.log(
        JSON.stringify({ event: 'queue.redrive.accepted', ...audit }),
      );
    }
  } finally {
    await queue.close();
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Queue operation failed.',
  );
  process.exitCode = 1;
});
