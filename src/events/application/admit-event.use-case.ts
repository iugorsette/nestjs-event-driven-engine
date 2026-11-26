import { Inject, Injectable, Optional } from "@nestjs/common";
import { IngestEventDto } from "../dto/ingest-event.dto";
import { fingerprintEvent } from "../event-fingerprint";
import {
  EVENT_ADMISSION_PORT,
  EventAdmissionPort,
} from "./event-admission.port";
import { PipelineMetricsService } from "../../observability/pipeline-metrics.service";

export interface AdmitEventResult {
  eventId: string;
  outcome: "accepted" | "conflict";
}

@Injectable()
export class AdmitEventUseCase {
  constructor(
    @Inject(EVENT_ADMISSION_PORT)
    private readonly admission: EventAdmissionPort,
    @Optional()
    @Inject(PipelineMetricsService)
    private readonly metrics?: PipelineMetricsService,
  ) {}

  async execute(event: IngestEventDto): Promise<AdmitEventResult> {
    const fingerprint = fingerprintEvent(event);
    let decision: Awaited<ReturnType<EventAdmissionPort["admit"]>>;
    try {
      decision = await this.admission.admit(event, fingerprint);
    } catch (error) {
      this.metrics?.recordAdmission("unavailable");
      throw error;
    }

    this.metrics?.recordAdmission(decision);

    if (decision === "conflict") {
      return { eventId: event.eventId, outcome: "conflict" };
    }

    // An identical retry receives the same logical acceptance result.
    return { eventId: event.eventId, outcome: "accepted" };
  }
}
