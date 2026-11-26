import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { RedisThrottlerStorage } from '../security/rate-limiting/redis-throttler-storage';
import { EVENT_QUEUE_NAME } from '../events/queue/event-queue.constants';

@Injectable()
export class ReadinessService {
  constructor(
    @InjectQueue(EVENT_QUEUE_NAME)
    private readonly eventQueue: Queue,
    private readonly throttlerStorage: RedisThrottlerStorage,
  ) {}

  async check(): Promise<void> {
    await Promise.all([
      this.eventQueue.getJobCounts(),
      this.throttlerStorage.checkConnection(),
    ]);
  }
}
