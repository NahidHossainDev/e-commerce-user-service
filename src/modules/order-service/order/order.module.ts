import { WalletModule } from '../../payment-service/wallet/wallet.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BlocklistModule } from 'src/modules/order-service/blocklist/blocklist.module';
import { CartModule } from 'src/modules/order-service/cart/cart.module';
import { CouponModule } from 'src/modules/order-service/coupon/coupon.module';
import { DeliveryConfigModule } from 'src/modules/order-service/delivery/delivery-config.module';
import {
  Address,
  AddressSchema,
} from 'src/modules/user-service/address/address.schema';
import { User, UserSchema } from 'src/modules/user-service/user/user.schema';
import { AdminOrderController, OrderController } from './controller';
import { OrderTrackingController } from './controller/order-tracking.controller';
import { OrderAuditService } from './order-audit.service';
import { OrderService } from './order.service';
import {
  OrderAuditLog,
  OrderAuditLogSchema,
} from './schemas/order-audit-log.schema';
import { Refund, RefundSchema } from '../refund/schemas/refund.schema';
import { Order, OrderSchema } from './schemas/order.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: OrderAuditLog.name, schema: OrderAuditLogSchema },
      { name: Address.name, schema: AddressSchema },
      { name: User.name, schema: UserSchema },
      { name: Refund.name, schema: RefundSchema },
    ]),
    BlocklistModule,
    CartModule,
    CouponModule,
    DeliveryConfigModule,
    WalletModule,
  ],
  controllers: [OrderController, OrderTrackingController, AdminOrderController],
  providers: [OrderService, OrderAuditService],
  exports: [OrderService],
})
export class OrderModule {}
