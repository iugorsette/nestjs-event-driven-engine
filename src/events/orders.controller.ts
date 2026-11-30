import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  ORDER_ID_PATTERN,
  PostgresEventStore,
} from '../persistence/postgres-event-store';
import { ProducerApiKeyGuard } from '../security/producer-api-key.guard';

@Controller('orders')
@UseGuards(ProducerApiKeyGuard)
export class OrdersController {
  constructor(private readonly store: PostgresEventStore) {}

  @Get(':orderId')
  async find(@Param('orderId') orderId: string) {
    if (!ORDER_ID_PATTERN.test(orderId)) {
      throw new BadRequestException('Invalid order ID.');
    }
    const order = await this.store.findOrder(orderId).catch(() => {
      throw new ServiceUnavailableException('Order storage is unavailable.');
    });
    if (!order) throw new NotFoundException();
    return order;
  }
}
