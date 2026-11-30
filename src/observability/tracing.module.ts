import { DynamicModule, Module, OnApplicationShutdown } from '@nestjs/common';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  NodeTracerProvider,
} from '@opentelemetry/sdk-trace-node';

class TracingRuntime implements OnApplicationShutdown {
  private readonly provider?: NodeTracerProvider;

  constructor(serviceName: string) {
    const url = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
    if (!url) return;

    let endpoint: URL;
    try {
      endpoint = new URL(url);
    } catch {
      throw new Error(
        'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT must be an HTTP(S) URL.',
      );
    }
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error(
        'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT must be an HTTP(S) URL without credentials, query or fragment.',
      );
    }

    const exporter = new OTLPTraceExporter({
      url: endpoint.href,
      timeoutMillis: 3_000,
    });
    this.provider = new NodeTracerProvider({
      resource: resourceFromAttributes({ 'service.name': serviceName }),
      spanProcessors: [new BatchSpanProcessor(exporter)],
    });
    this.provider.register({ propagator: null });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.provider?.shutdown().catch(() => {
      process.stderr.write('{"event":"tracing.shutdown.failed"}\n');
    });
  }
}

@Module({})
export class TracingModule {
  static forService(serviceName: string): DynamicModule {
    return {
      module: TracingModule,
      providers: [
        {
          provide: TracingRuntime,
          useFactory: () => new TracingRuntime(serviceName),
        },
      ],
    };
  }
}
