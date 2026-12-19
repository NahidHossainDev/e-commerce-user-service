jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { PaymentCompletedEvent } from 'src/modules/payment-service/payment/payment.events';
import { OrderService } from './order.service';

const OID = '64b000000000000000000001';
const UID = '64b000000000000000000002';

describe('OrderService.handlePaymentCompleted after delivery failure', () => {
  let order: any;
  let service: OrderService;
  let wallet: any;
  let session: any;

  const event = (txn = 'TXN1') =>
    new PaymentCompletedEvent('p1', txn, OID, UID, 800, 'BKASH', new Date());

  beforeEach(() => {
    order = {
      _id: OID,
      orderId: 'ORD-1',
      userId: { toString: () => UID },
      status: OrderStatus.DELIVERY_FAILED,
      totalRefundedAmount: 0,
      billingInfo: {
        payableAmount: 1000,
        walletUsed: 200,
        cashbackUsed: 0,
        paymentMethod: PaymentMethod.BKASH,
        paymentStatus: PaymentStatus.FAILED,
      },
      save: jest.fn().mockResolvedValue(undefined),
    };
    session = {
      withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    wallet = { creditRefund: jest.fn().mockResolvedValue(undefined) };
    service = new OrderService(
      { findById: jest.fn().mockResolvedValue(order) } as any,
      {} as any,
      {} as any,
      {} as any,
      { emit: jest.fn() } as any,
      { startSession: jest.fn().mockResolvedValue(session) } as any,
      wallet,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  });

  it('credits a late payment to the wallet and never marks it PAID', async () => {
    await service.handlePaymentCompleted(event());
    expect(wallet.creditRefund).toHaveBeenCalledWith(
      UID,
      800,
      'ORDER-DELIVERY-FAILED-LATE-ORD-1-TXN1',
      session,
    );
    expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.REFUNDED);
    expect(order.billingInfo.paymentTransactionId).toBe('TXN1');
    expect(order.totalRefundedAmount).toBe(800);
    expect(order.status).toBe(OrderStatus.DELIVERY_FAILED);
    expect(order.save).toHaveBeenCalledWith({ session });
  });

  it('ignores a duplicate event once the payment was refunded', async () => {
    order.billingInfo.paymentStatus = PaymentStatus.REFUNDED;
    await service.handlePaymentCompleted(event());
    expect(wallet.creditRefund).not.toHaveBeenCalled();
    expect(order.save).not.toHaveBeenCalled();
    expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.REFUNDED);
  });

  it('does not flip a REFUNDED delivery-failed order back to PAID', async () => {
    order.billingInfo.paymentStatus = PaymentStatus.REFUNDED;
    order.totalRefundedAmount = 1000;
    await service.handlePaymentCompleted(event('TXN2'));
    expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.REFUNDED);
    expect(order.totalRefundedAmount).toBe(1000);
  });
});
