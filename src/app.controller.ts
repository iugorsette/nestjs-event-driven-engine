import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ReadinessService } from './observability/readiness.service';

@Controller()
export class AppController {
  constructor(private readonly readiness: ReadinessService) {}

  @Get('/health')
  @SkipThrottle()
  getHealth(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('/health/live')
  @SkipThrottle()
  getLiveness(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('/health/ready')
  @SkipThrottle()
  async getReadiness(): Promise<{ status: 'ok' }> {
    try {
      await this.readiness.check();
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
  }
}
