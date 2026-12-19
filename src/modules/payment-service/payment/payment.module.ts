import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Order,
  OrderSchema,
} from '../../order-service/order/schemas/order.schema';
import { WalletModule } from '../wallet/wallet.module';
import { AdminPaymentController, PaymentController } from './controller';
import { PaymentListener } from './listeners/payment.listener';
import { PaymentService } from './payment.service';
import { Payment, PaymentSchema } from './schemas/payment.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Payment.name, schema: PaymentSchema },
      { name: Order.name, schema: OrderSchema },
    ]),
    WalletModule,
  ],
  controllers: [PaymentController, AdminPaymentController],
  providers: [PaymentService, PaymentListener],
  exports: [PaymentService],
})
export class PaymentModule {}
