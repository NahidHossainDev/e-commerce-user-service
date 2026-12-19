import { WalletModule } from '../../payment-service/wallet/wallet.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CartModule } from 'src/modules/order-service/cart/cart.module';
import { CouponModule } from 'src/modules/order-service/coupon/coupon.module';
import { DeliveryConfigModule } from 'src/modules/order-service/delivery/delivery-config.module';
import { Address, AddressSchema } from 'src/modules/user-service/address/address.schema';
import { User, UserSchema } from 'src/modules/user-service/user/user.schema';
import { AdminOrderController, OrderController } from './controller';
import { OrderService } from './order.service';
import { Order, OrderSchema } from './schemas/order.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Address.name, schema: AddressSchema },
      { name: User.name, schema: UserSchema },
    ]),
    CartModule,
    CouponModule,
    DeliveryConfigModule,
    WalletModule,
  ],
  controllers: [OrderController, AdminOrderController],
  providers: [OrderService],
  exports: [OrderService],
})
export class OrderModule {}


