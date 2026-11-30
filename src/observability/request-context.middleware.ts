import { randomUUID } from "node:crypto";
import { Injectable, NestMiddleware } from "@nestjs/common";
import { NextFunction, Request, Response } from "express";
import { context } from "@opentelemetry/api";
import { performance } from "node:perf_hooks";
import { RequestContext } from "./request-context";
import { PipelineMetricsService } from "./pipeline-metrics.service";
import { StructuredLogger } from "./structured-logger";
import { traceIngestionRequest } from "./event-tracing";

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(
    private readonly logger: StructuredLogger,
    private readonly metrics: PipelineMetricsService,
  ) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const requestId = randomUUID();
    const startedAt = performance.now();
    response.setHeader("x-request-id", requestId);

    const handle = () =>
      RequestContext.run(requestId, () => {
        this.logger.log(
          { event: "http.request.started", method: request.method },
          RequestContextMiddleware.name,
        );

        response.once(
          "finish",
          context.bind(context.active(), () => {
            const durationMs = performance.now() - startedAt;
            const durationSeconds = durationMs / 1_000;
            if (request.path !== "/metrics") {
              this.metrics.recordHttpRequest(
                request.method,
                request.route?.path,
                response.statusCode,
                durationSeconds,
              );
            }

            this.logger.log(
              {
                event: "http.request.completed",
                method: request.method,
                statusCode: response.statusCode,
                durationMs: Math.round(durationMs * 100) / 100,
              },
              RequestContextMiddleware.name,
            );
          }),
        );

        next();
      });
    const originalPath = request.originalUrl.split("?", 1)[0];
    if (
      request.method === "POST" &&
      originalPath.toLowerCase().replace(/\/$/, "") === "/events"
    ) {
      traceIngestionRequest(response, handle);
      return;
    }
    handle();
  }
}
