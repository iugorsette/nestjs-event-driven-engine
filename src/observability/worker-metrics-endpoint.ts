import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { createServer, Server, ServerResponse } from 'node:http';
import { digestMetricsToken, matchesMetricsToken } from './metrics-token';
import { WorkerMetricsService } from './worker-metrics.service';

@Injectable()
export class WorkerMetricsEndpoint implements OnModuleDestroy {
  private server?: Server;

  constructor(private readonly metrics: WorkerMetricsService) {}

  async listen({
    host,
    port,
    token,
  }: {
    host: string;
    port: number;
    token: string;
  }): Promise<number> {
    const expectedDigest = digestMetricsToken(token);
    const server = createServer((request, response) => {
      if (request.method !== 'GET' || request.url !== '/metrics') {
        response.writeHead(404).end();
      } else if (
        !matchesMetricsToken(request.headers.authorization, expectedDigest)
      ) {
        response.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      } else {
        void this.scrape(response);
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Worker metrics failed to bind TCP.');
    return address.port;
  }

  async onModuleDestroy(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  }

  private async scrape(response: ServerResponse): Promise<void> {
    const body = await this.metrics.metrics().catch(() => undefined);
    if (body === undefined) {
      response.writeHead(503).end();
      return;
    }
    response
      .writeHead(200, { 'content-type': this.metrics.contentType() })
      .end(body);
  }
}
