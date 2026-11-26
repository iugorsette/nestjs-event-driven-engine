import "reflect-metadata";
import * as assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  Req,
} from "@nestjs/common";
import { AppController } from "../src/app.controller";
import { loadAppConfig } from "../src/config/app-config";
import { createApp } from "../src/create-app";
import { RequestContextMiddleware } from "../src/observability/request-context.middleware";
import { ReadinessService } from "../src/observability/readiness.service";
import {
  MetricsController,
  MetricsTokenGuard,
} from "../src/observability/metrics.controller";
import { PipelineMetricsService } from "../src/observability/pipeline-metrics.service";
import { StructuredLogger } from "../src/observability/structured-logger";
import { APP_CONFIG } from "../src/config/app-config";

const readinessState = { available: true };
const readinessStub = {
  async check(): Promise<void> {
    if (!readinessState.available) throw new Error("dependency unavailable");
  },
};
const metricsToken = "metrics-test-token-0123456789abcdef";
const metricsStub = {
  recordHttpRequest() {},
  recordAdmission() {},
  async metrics() {
    return "# HELP test_metric Test metric\ntest_metric 1\n";
  },
  contentType() {
    return "text/plain; version=0.0.4; charset=utf-8";
  },
};

@Controller("test-client-ip")
class ClientIpTestController {
  @Get()
  getClientIp(@Req() request: { ip: string }): { ip: string } {
    return { ip: request.ip };
  }
}

@Module({
  controllers: [AppController, ClientIpTestController, MetricsController],
  providers: [
    StructuredLogger,
    RequestContextMiddleware,
    MetricsTokenGuard,
    { provide: PipelineMetricsService, useValue: metricsStub },
    {
      provide: APP_CONFIG,
      useValue: loadAppConfig({
        NODE_ENV: "test",
        METRICS_BEARER_TOKEN: metricsToken,
      }),
    },
    { provide: ReadinessService, useValue: readinessStub },
  ],
})
class TestAppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes("*");
  }
}

describe("HTTP application", () => {
  let app: INestApplication;
  let baseUrl: string;

  before(async () => {
    readinessState.available = true;
    app = await createApp(
      loadAppConfig({ NODE_ENV: "test", METRICS_BEARER_TOKEN: metricsToken }),
      false,
      TestAppModule,
    );
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });

  after(async () => {
    await app.close();
  });

  it("returns health status and a server-generated request ID", async () => {
    const response = await fetch(`${baseUrl}/health`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
    assert.match(
      response.headers.get("x-request-id") ?? "",
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("keeps liveness healthy and marks readiness unavailable when dependencies fail", async () => {
    const ready = await fetch(`${baseUrl}/health/ready`);
    assert.equal(ready.status, 200);

    readinessState.available = false;
    const unavailable = await fetch(`${baseUrl}/health/ready`);
    const liveness = await fetch(`${baseUrl}/health/live`);
    const legacyHealth = await fetch(`${baseUrl}/health`);
    readinessState.available = true;

    assert.equal(unavailable.status, 503);
    assert.equal(liveness.status, 200);
    assert.equal(legacyHealth.status, 200);
  });

  it("applies security headers to HTTP responses", async () => {
    const response = await fetch(`${baseUrl}/health`);

    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.ok(response.headers.get("x-frame-options"));
  });

  it("protects the Prometheus scrape endpoint with its configured bearer token", async () => {
    const missingToken = await fetch(`${baseUrl}/metrics`);
    const invalidToken = await fetch(`${baseUrl}/metrics`, {
      headers: { authorization: `Bearer ${"x".repeat(32)}` },
    });
    const authorized = await fetch(`${baseUrl}/metrics`, {
      headers: { authorization: `Bearer ${metricsToken}` },
    });

    assert.equal(missingToken.status, 401);
    assert.equal(invalidToken.status, 401);
    assert.equal(authorized.status, 200);
    assert.match(authorized.headers.get("content-type") ?? "", /text\/plain/);
    assert.match(await authorized.text(), /test_metric 1/);
  });

  it("ignores forwarded IP headers when no proxy is trusted", async () => {
    const response = await fetch(`${baseUrl}/test-client-ip`, {
      headers: { "x-forwarded-for": "198.51.100.99" },
    });

    assert.deepEqual(await response.json(), { ip: "127.0.0.1" });
  });

  it("rejects JSON request bodies larger than 256 KiB", async () => {
    const bodyAboveLimit = JSON.stringify({ data: "x".repeat(260 * 1024) });
    const response = await fetch(`${baseUrl}/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyAboveLimit,
    });

    assert.equal(response.status, 413);
  });

  it("parses a JSON body at the exact 256 KiB boundary", async () => {
    const prefix = '{"payload":"';
    const suffix = '"}';
    const body = `${prefix}${"x".repeat(256 * 1024 - prefix.length - suffix.length)}${suffix}`;

    const response = await fetch(`${baseUrl}/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });

    assert.equal(response.status, 404);
  });
});
