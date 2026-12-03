import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  EventProcessorPort,
  EventProcessingResult,
  PermanentEventError,
} from '../events/application/event-processor.port';
import { IngestEventDto } from '../events/dto/ingest-event.dto';
import { fingerprintEvent } from '../events/event-fingerprint';
import { ORDER_PROJECTED_EVENT_TYPE } from '../events/queue/event-queue.constants';
import { PostgresPool } from './postgres-pool';

export const ORDER_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

interface OrderCreated {
  orderId: string;
  totalCents: number;
}

function parseOrderCreated(event: IngestEventDto): OrderCreated | undefined {
  if (event.eventType !== 'order.created') return;
  if (event.schemaVersion !== 1) {
    throw new PermanentEventError('Unsupported order.created schema version.');
  }
  const { orderId, totalCents } = event.payload;
  if (
    typeof orderId !== 'string' ||
    !ORDER_ID_PATTERN.test(orderId) ||
    typeof totalCents !== 'number' ||
    !Number.isSafeInteger(totalCents) ||
    totalCents < 0
  ) {
    throw new PermanentEventError('Invalid order.created payload.');
  }
  return { orderId, totalCents };
}

@Injectable()
export class PostgresEventStore implements EventProcessorPort {
  constructor(private readonly pool: PostgresPool) {}

  async process(event: IngestEventDto): Promise<EventProcessingResult> {
    const order = parseOrderCreated(event);
    const fingerprint = fingerprintEvent(event);
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('begin');
      const receipt = await client.query(
        `insert into processed_events (event_id, fingerprint, event_type)
         values ($1, $2, $3) on conflict (event_id) do nothing`,
        [event.eventId, fingerprint, event.eventType],
      );
      if (receipt.rowCount === 0) {
        const existing = await client.query<{ fingerprint: string }>(
          'select fingerprint from processed_events where event_id = $1',
          [event.eventId],
        );
        if (existing.rows[0]?.fingerprint !== fingerprint) {
          throw new PermanentEventError(
            'Event ID already processed with different content.',
          );
        }
      } else if (order) {
        const projection = await client.query(
          `insert into order_projection (order_id, event_id, total_cents, occurred_at)
           values ($1, $2, $3, $4) on conflict (order_id) do nothing`,
          [order.orderId, event.eventId, order.totalCents, event.occurredAt],
        );
        if (projection.rowCount === 0) {
          throw new PermanentEventError('Order ID already exists.');
        }
        const projected: IngestEventDto = {
          eventId: randomUUID(),
          eventType: ORDER_PROJECTED_EVENT_TYPE,
          schemaVersion: 1,
          occurredAt: new Date().toISOString(),
          payload: { ...order, sourceEventId: event.eventId },
        };
        await client.query(
          `insert into event_outbox (event_id, source_event_id, event)
           values ($1, $2, $3)`,
          [projected.eventId, event.eventId, projected],
        );
      }
      await client.query('commit');
      return { effectPersisted: receipt.rowCount === 1 && order !== undefined };
    } catch (error) {
      try {
        await client.query('rollback');
      } catch {
        discardClient = true;
      }
      throw error;
    } finally {
      client.release(discardClient);
    }
  }

  async findOrder(orderId: string) {
    const result = await this.pool.query<{
      orderId: string;
      eventId: string;
      totalCents: string;
      occurredAt: Date;
    }>(
      `select order_id as "orderId", event_id as "eventId",
              total_cents::text as "totalCents", occurred_at as "occurredAt"
       from order_projection where order_id = $1`,
      [orderId],
    );
    const order = result.rows[0];
    if (order) return { ...order, totalCents: Number(order.totalCents) };
  }
}
