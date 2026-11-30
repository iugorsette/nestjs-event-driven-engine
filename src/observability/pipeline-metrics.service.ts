import { InjectQueue } from "@nestjs/bullmq";
import { Injectable } from "@nestjs/common";
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from "@prometheus-io/client";
import { Queue } from "bullmq";
import { EVENT_QUEUE_NAME } from "../events/queue/event-queue.constants";

const metricLabels = {
  httpMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OTHER"] as const,
  routes: [
    "/health",
    "/health/live",
    "/health/ready",
    "/events",
    "/orders/:orderId",
    "unmatched",
  ] as const,
  statusClasses: ["1xx", "2xx", "3xx", "4xx", "5xx", "other"] as const,
  admissionOutcomes: [
    "accepted",
    "duplicate",
    "conflict",
    "unavailable",
  ] as const,
  queueStates: ["waiting", "active", "delayed", "failed"] as const,
};

type HttpMethod = (typeof metricLabels.httpMethods)[number];
type Route = (typeof metricLabels.routes)[number];
type StatusClass = (typeof metricLabels.statusClasses)[number];
type AdmissionOutcome = (typeof metricLabels.admissionOutcomes)[number];

@Injectable()
export class PipelineMetricsService {
  private readonly registry = new Registry();
  private readonly httpRequests: Counter<"method" | "route" | "status_class">;
  private readonly httpDuration: Histogram<"method" | "route" | "status_class">;
  private readonly admissions: Counter<"outcome">;

  constructor(
    @InjectQueue(EVENT_QUEUE_NAME)
    queue: Queue,
  ) {
    collectDefaultMetrics({ register: this.registry, prefix: "hteda_" });

    this.httpRequests = new Counter({
      name: "hteda_http_requests_total",
      help: "HTTP requests served by the API.",
      labelNames: ["method", "route", "status_class"] as const,
      registers: [this.registry],
    });

    this.httpDuration = new Histogram({
      name: "hteda_http_request_duration_seconds",
      help: "HTTP request duration in seconds.",
      labelNames: ["method", "route", "status_class"] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    this.admissions = new Counter({
      name: "hteda_event_admissions_total",
      help: "Event admission decisions made by the API.",
      labelNames: ["outcome"] as const,
      registers: [this.registry],
    });

    new Gauge({
      name: "hteda_queue_jobs",
      help: "Current event queue jobs by state.",
      labelNames: ["state"] as const,
      registers: [this.registry],
      async collect() {
        try {
          const counts = await queue.getJobCounts(...metricLabels.queueStates);
          for (const state of metricLabels.queueStates) {
            this.set({ state }, counts[state] ?? 0);
          }
          this.set({ state: "collection_error" }, 0);
        } catch {
          // A scrape must still return process and request metrics during a
          // Redis outage; readiness reports dependency failure separately.
          this.set({ state: "collection_error" }, 1);
        }
      },
    });

    new Gauge({
      name: "hteda_queue_oldest_waiting_age_seconds",
      help: "Age in seconds of the oldest job in the waiting queue.",
      registers: [this.registry],
      async collect() {
        try {
          const [oldest] = await queue.getWaiting(0, 0);
          this.set(oldest ? Math.max(0, Date.now() - oldest.timestamp) / 1_000 : 0);
        } catch {
          this.remove();
        }
      },
    });
  }

  recordHttpRequest(
    method: string,
    route: string | string[] | undefined,
    statusCode: number,
    durationSeconds: number,
  ): void {
    const labels = {
      method: this.normalizeMethod(method),
      route: this.normalizeRoute(route),
      status_class: this.statusClass(statusCode),
    };
    this.httpRequests.inc(labels);
    this.httpDuration.observe(labels, durationSeconds);
  }

  recordAdmission(outcome: AdmissionOutcome): void {
    this.admissions.inc({ outcome });
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }

  contentType(): string {
    return this.registry.contentType;
  }

  private normalizeMethod(method: string): HttpMethod {
    const normalized = method.toUpperCase();
    return metricLabels.httpMethods.includes(normalized as HttpMethod)
      ? (normalized as HttpMethod)
      : "OTHER";
  }

  private normalizeRoute(route: string | string[] | undefined): Route {
    const path = Array.isArray(route) ? route[0] : route;
    return metricLabels.routes.includes(path as Route)
      ? (path as Route)
      : "unmatched";
  }

  private statusClass(statusCode: number): StatusClass {
    const statusClass = Math.floor(statusCode / 100);
    return statusClass >= 1 && statusClass <= 5
      ? (`${statusClass}xx` as StatusClass)
      : "other";
  }
}
