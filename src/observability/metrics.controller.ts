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
import { createHash, timingSafeEqual } from "node:crypto";
import { Request, Response } from "express";
import { APP_CONFIG, AppConfig } from "../config/app-config";
import { PipelineMetricsService } from "./pipeline-metrics.service";

@Injectable()
export class MetricsTokenGuard implements CanActivate {
  private readonly expectedDigest: Buffer | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.expectedDigest = config.metricsBearerToken
      ? createHash("sha256").update(config.metricsBearerToken).digest()
      : undefined;
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.expectedDigest) throw new NotFoundException();

    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers.authorization;
    const match =
      typeof header === "string"
        ? /^Bearer ([\x21-\x7E]{32,256})$/.exec(header)
        : null;
    const suppliedDigest = createHash("sha256")
      .update(match?.[1] ?? "")
      .digest();

    if (!timingSafeEqual(this.expectedDigest, suppliedDigest)) {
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
