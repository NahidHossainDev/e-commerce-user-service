import { Module } from '@nestjs/common';
import { BlocklistModule } from './blocklist/blocklist.module';
import { CartModule } from './cart/cart.module';
import { CouponModule } from './coupon/coupon.module';
import { DeliveryConfigModule } from './delivery/delivery-config.module';
import { IssueModule } from './issue/issue.module';
import { OrderModule } from './order/order.module';
import { RefundModule } from './refund/refund.module';

@Module({
  imports: [
    OrderModule,
    BlocklistModule,
    CartModule,
    CouponModule,
    RefundModule,
    IssueModule,
    DeliveryConfigModule,
  ],
  exports: [
    OrderModule,
    BlocklistModule,
    CartModule,
    CouponModule,
    RefundModule,
    IssueModule,
    DeliveryConfigModule,
  ],
})
export class OrderServiceModule {}
