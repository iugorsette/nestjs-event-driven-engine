import "reflect-metadata";
import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Queue } from "bullmq";
import { PipelineMetricsService } from "../src/observability/pipeline-metrics.service";

describe("pipeline metrics", () => {
  it("exposes bounded HTTP and admission metrics plus current queue depth", async () => {
    const queue = {
      async getJobCounts() {
        return { waiting: 3, active: 2, delayed: 1, failed: 4 };
      },
      async getWaiting(start: number, end: number) {
        assert.deepEqual([start, end], [0, 0]);
        return [{ timestamp: Date.now() - 10_000 }];
      },
    } as unknown as Queue;
    const metrics = new PipelineMetricsService(queue);

    metrics.recordHttpRequest("POST", "/events", 202, 0.025);
    metrics.recordHttpRequest("POST", "/events/secret-event-id", 409, 0.05);
    metrics.recordAdmission("accepted");
    metrics.recordAdmission("duplicate");
    metrics.recordAdmission("conflict");
    metrics.recordAdmission("unavailable");

    const exposition = await metrics.metrics();
    assert.match(
      exposition,
      /hteda_http_requests_total\{method="POST",route="\/events",status_class="2xx"\} 1/,
    );
    assert.match(
      exposition,
      /hteda_http_requests_total\{method="POST",route="unmatched",status_class="4xx"\} 1/,
    );
    assert.match(
      exposition,
      /hteda_event_admissions_total\{outcome="duplicate"\} 1/,
    );
    assert.match(exposition, /hteda_queue_jobs\{state="waiting"\} 3/);
    assert.match(exposition, /hteda_queue_jobs\{state="active"\} 2/);
    const age = /^hteda_queue_oldest_waiting_age_seconds (.+)$/m.exec(exposition);
    assert.ok(Number(age?.[1]) >= 10);
    assert.doesNotMatch(exposition, /secret-event-id/);
  });

  it("keeps scrape available and signals a queue collection error when Redis fails", async () => {
    const queue = {
      async getJobCounts() {
        throw new Error("private redis connection details");
      },
      async getWaiting() {
        throw new Error("private redis connection details");
      },
    } as unknown as Queue;
    const exposition = await new PipelineMetricsService(queue).metrics();

    assert.match(exposition, /hteda_queue_jobs\{state="collection_error"\} 1/);
    assert.doesNotMatch(exposition, /^hteda_queue_oldest_waiting_age_seconds /m);
    assert.doesNotMatch(exposition, /private redis connection details/);
  });
});
