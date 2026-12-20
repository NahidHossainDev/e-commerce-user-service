import { Body, Controller, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { TrackOrderDto } from '../dto/order.dto';
import { OrderService } from '../order.service';

/** Public (no login): a customer follows an order with its number and phone. */
@ApiTags('Orders')
@Controller('orders')
export class OrderTrackingController {
  constructor(private readonly orderService: OrderService) {}

  @Post('track')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary: 'Track an order by order number and delivery phone',
  })
  track(@Body() dto: TrackOrderDto) {
    return this.orderService.trackOrder(dto);
  }
}
