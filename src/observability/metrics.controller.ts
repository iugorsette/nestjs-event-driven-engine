import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Inject,
  Injectable,
  NotFoundException,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { Request, Response } from "express";
import { APP_CONFIG, AppConfig } from "../config/app-config";
import { PipelineMetricsService } from "./pipeline-metrics.service";
import { digestMetricsToken, matchesMetricsToken } from "./metrics-token";

@Injectable()
export class MetricsTokenGuard implements CanActivate {
  private readonly expectedDigest: Buffer | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.expectedDigest = config.metricsBearerToken
      ? digestMetricsToken(config.metricsBearerToken)
      : undefined;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.expectedDigest) throw new NotFoundException();

    const request = context.switchToHttp().getRequest<Request>();
    if (!matchesMetricsToken(request.headers.authorization, this.expectedDigest)) {
      throw new UnauthorizedException(
        "A valid metrics bearer token is required.",
      );
    }

    return true;
  }
}

@Controller()
@UseGuards(MetricsTokenGuard)
export class MetricsController {
  constructor(private readonly metrics: PipelineMetricsService) {}

  @Get("/metrics")
  @SkipThrottle()
  async getMetrics(@Res() response: Response): Promise<void> {
    response.setHeader("content-type", this.metrics.contentType());
    response.status(200).send(await this.metrics.metrics());
  }
}
