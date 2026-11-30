import { Injectable } from '@nestjs/common';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from '@prometheus-io/client';

export type AttemptOutcome =
  'completed' | 'retryable_error' | 'permanent_error';

@Injectable()
export class WorkerMetricsService {
  private readonly registry = new Registry();
  private readonly attempts = new Counter<'outcome'>({
    name: 'hteda_worker_attempts_total',
    help: 'Finished worker attempts by handler outcome.',
    labelNames: ['outcome'],
    registers: [this.registry],
  });
  private readonly duration = new Histogram<'outcome'>({
    name: 'hteda_worker_attempt_duration_seconds',
    help: 'Time spent validating and processing a job attempt.',
    labelNames: ['outcome'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [this.registry],
  });
  private readonly retries = new Counter({
    name: 'hteda_worker_retry_attempts_total',
    help: 'Worker attempts started after a prior attempt.',
    registers: [this.registry],
  });
  private readonly orderCommitLatency = new Histogram({
    name: 'hteda_order_enqueue_to_commit_seconds',
    help: 'Time from the original job timestamp to acknowledgement of a new order projection commit.',
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120],
    registers: [this.registry],
  });
  private readonly invalidOrderTimestamps = new Counter({
    name: 'hteda_order_enqueue_to_commit_invalid_timestamp_total',
    help: 'New order projections omitted from the latency histogram due to an invalid or future job timestamp.',
    registers: [this.registry],
  });
  private readonly stalls = new Counter({
    name: 'hteda_worker_stalled_jobs_total',
    help: 'Stalled job notifications emitted by this worker.',
    registers: [this.registry],
  });
  private readonly active = new Gauge({
    name: 'hteda_worker_active_attempts',
    help: 'Job attempts currently executing in this process.',
    registers: [this.registry],
  });
  private readonly concurrency = new Gauge({
    name: 'hteda_worker_concurrency',
    help: 'Configured concurrency of this worker process.',
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'hteda_worker_' });
    for (const outcome of [
      'completed',
      'retryable_error',
      'permanent_error',
    ] as const) {
      this.attempts.inc({ outcome }, 0);
      this.duration.zero({ outcome });
    }
  }

  setConcurrency(value: number): void {
    this.concurrency.set(value);
  }

  beginAttempt(isRetry: boolean): (outcome: AttemptOutcome) => void {
    const finishTimer = this.duration.startTimer();
    if (isRetry) this.retries.inc();
    this.active.inc();
    return (outcome) => {
      finishTimer({ outcome });
      this.attempts.inc({ outcome });
      this.active.dec();
    };
  }

  recordStall(): void {
    this.stalls.inc();
  }

  recordOrderCommit(enqueuedAt: number): void {
    const elapsed = Date.now() - enqueuedAt;
    if (!Number.isFinite(enqueuedAt) || elapsed < 0) {
      this.invalidOrderTimestamps.inc();
      return;
    }
    this.orderCommitLatency.observe(elapsed / 1_000);
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }

  contentType(): string {
    return this.registry.contentType;
  }
}
