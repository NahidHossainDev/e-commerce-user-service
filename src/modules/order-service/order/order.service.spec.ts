import { BLOCKED_ORDER_MESSAGE } from '../blocklist/blocklist.service';
// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { PaymentCompletedEvent } from 'src/modules/payment-service/payment/payment.events';
import { OrderService } from './order.service';

const OID = '64b000000000000000000001';
const UID = '64b000000000000000000002';

const makeOrder = (over: Record<string, any> = {}) => ({
  _id: OID,
  orderId: 'ORD-1',
  userId: { toString: () => UID },
  status: OrderStatus.PENDING,
  billingInfo: {
    totalAmount: 4000,
    discount: 0,
    couponDiscount: 0,
    payableAmount: 4000,
    walletUsed: 0,
    cashbackUsed: 0,
    paymentStatus: PaymentStatus.PENDING,
    paymentMethod: PaymentMethod.BKASH,
    paymentAttempt: 0,
  },
  set: jest.fn(),
  save: jest.fn().mockImplementation(function (this: any) {
    return Promise.resolve({ ...this, toObject: () => ({}) });
  }),
  ...over,
});

describe('OrderService payments', () => {
  const original = process.env.ALLOW_ONLINE_PAYMENTS;
  let order: any;
  let service: OrderService;
  const emitter: any = { emitAsync: jest.fn(), emit: jest.fn() };

  beforeEach(() => {
    delete process.env.ALLOW_ONLINE_PAYMENTS;
    order = makeOrder();
    const model: any = {
      findOne: jest.fn().mockImplementation(() => Promise.resolve(order)),
      findById: jest.fn().mockImplementation(() => Promise.resolve(order)),
    };
    service = new OrderService(
      model,
      {} as any,
      {} as any,
      {} as any,
      emitter,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  });

  afterEach(() => {
    if (original === undefined) delete process.env.ALLOW_ONLINE_PAYMENTS;
    else process.env.ALLOW_ONLINE_PAYMENTS = original;
  });

  describe('retryPayment', () => {
    it.each([
      OrderStatus.CONFIRMED,
      OrderStatus.SHIPPED,
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
    ])('rejects %s orders (B60)', async (status) => {
      order.status = status;
      await expect(
        service.retryPayment(UID, OID, { paymentMethod: PaymentMethod.COD }),
      ).rejects.toThrow(BadRequestException);
      expect(order.save).not.toHaveBeenCalled();
    });

    it('re-checks the COD cap using stored billing', async () => {
      order.billingInfo.payableAmount = 5001;
      await expect(
        service.retryPayment(UID, OID, { paymentMethod: PaymentMethod.COD }),
      ).rejects.toThrow(/cannot exceed/);
      expect(order.save).not.toHaveBeenCalled();
    });

    it('re-checks the minimum subtotal', async () => {
      order.billingInfo.totalAmount = 150;
      order.billingInfo.discount = 100;
      await expect(
        service.retryPayment(UID, OID, { paymentMethod: PaymentMethod.COD }),
      ).rejects.toThrow(/Minimum order amount/);
    });

    it('switches a PENDING order within limits to COD', async () => {
      await service.retryPayment(UID, OID, {
        paymentMethod: PaymentMethod.COD,
      });
      expect(order.billingInfo.paymentMethod).toBe(PaymentMethod.COD);
      expect(order.save).toHaveBeenCalled();
    });

    it('rejects online methods while online payments are off', async () => {
      await expect(
        service.retryPayment(UID, OID, { paymentMethod: PaymentMethod.BKASH }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('handlePaymentCompleted', () => {
    const event = (amount: number) =>
      new PaymentCompletedEvent(
        'p1',
        'TXN1',
        OID,
        UID,
        amount,
        'BKASH',
        new Date(),
      );

    it('ignores an event whose amount does not match', async () => {
      await service.handlePaymentCompleted(event(0));
      expect(order.save).not.toHaveBeenCalled();
      expect(order.status).toBe(OrderStatus.PENDING);
    });

    it('marks the order paid and confirmed when the amount matches', async () => {
      await service.handlePaymentCompleted(event(4000));
      expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.PAID);
      expect(order.status).toBe(OrderStatus.CONFIRMED);
    });

    it('skips an order that is already PAID (duplicate event)', async () => {
      order.billingInfo.paymentStatus = PaymentStatus.PAID;
      order.billingInfo.paymentTransactionId = 'TXN0';
      await service.handlePaymentCompleted(event(4000));
      expect(order.save).not.toHaveBeenCalled();
      expect(order.billingInfo.paymentTransactionId).toBe('TXN0');
    });

    it('accounts for wallet/cashback already used', async () => {
      order.billingInfo.walletUsed = 1000;
      await service.handlePaymentCompleted(event(3000));
      expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.PAID);
    });
  });
});

const strictStub = (name: string): any =>
  new Proxy(
    {},
    {
      get: (_t, prop) => {
        throw new Error(
          `${name} must not be used (swapped constructor slot): ${String(prop)}`,
        );
      },
    },
  );
const userModelMustNotBeUsed = strictStub('userModel');

describe('OrderService.checkout blocklist', () => {
  const NEUTRAL = 'We could not place this order. Please contact support.';
  const build = (blocked: boolean) => {
    const cart = { items: [{ isSelected: true, isOutOfStock: false }] };
    const cartService: any = {
      getCartDocument: jest.fn().mockResolvedValue(cart),
    };
    const emitter: any = {
      emitAsync: jest.fn().mockResolvedValue([
        {
          isValid: true,
          address: {
            phoneNumber: '01712345678',
            street: 'S',
            city: 'Dhaka',
            postalCode: '1',
          },
        },
      ]),
      emit: jest.fn(),
    };
    const connection: any = { startSession: jest.fn() };
    const blocklist: any = { isBlocked: jest.fn().mockResolvedValue(blocked) };
    const service = new OrderService(
      {} as any,
      cartService,
      {} as any,
      {} as any,
      emitter,
      connection,
      {} as any,
      userModelMustNotBeUsed,
      blocklist,
      {} as any,
      {} as any,
    );
    (service as any).assertCheckoutLimits = jest
      .fn()
      .mockResolvedValue(undefined);
    // stop right after the blocklist check when allowed
    (service as any).calculateBilling = jest
      .fn()
      .mockRejectedValue(new Error('PASSED'));
    return { service, blocklist, connection };
  };

  it('rejects with the neutral message before any transaction', async () => {
    const { service, connection, blocklist } = build(true);
    await expect(
      service.checkout(UID, { addressId: OID } as any),
    ).rejects.toThrow(NEUTRAL);
    await expect(
      service.checkout(UID, { addressId: OID } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(blocklist.isBlocked).toHaveBeenCalledWith({
      userId: UID,
      phone: '01712345678',
      street: 'S',
      city: 'Dhaka',
      postalCode: '1',
    });
    expect(connection.startSession).not.toHaveBeenCalled();
  });

  it('passes an evasive-format address phone through to the blocklist', async () => {
    const { service, blocklist } = build(true);
    (service as any).eventEmitter.emitAsync.mockResolvedValue([
      {
        isValid: true,
        address: {
          phoneNumber: '+88001712345678x12',
          street: 'S',
          city: 'Dhaka',
        },
      },
    ]);
    await expect(
      service.checkout(UID, { addressId: OID } as any),
    ).rejects.toThrow(NEUTRAL);
    expect(blocklist.isBlocked).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '+88001712345678x12' }),
    );
  });

  it('continues past the check when not blocked', async () => {
    const { service } = build(false);
    await expect(
      service.checkout(UID, { addressId: OID } as any),
    ).rejects.toThrow('PASSED');
  });
});

describe('OrderService.assertCheckoutLimits', () => {
  const build = (counts: Record<string, number>) => {
    const countDocuments = jest.fn((filter: any) => {
      if (filter.status) return Promise.resolve(counts.open ?? 0);
      if (filter['orderMeta.phoneKey'])
        return Promise.resolve(counts.phone ?? 0);
      if (filter['orderMeta.addressKey'])
        return Promise.resolve(counts.address ?? 0);
      if (filter['orderMeta.ip']) return Promise.resolve(counts.ip ?? 0);
      return Promise.resolve(counts.user ?? 0);
    });
    const service = Object.create(OrderService.prototype);
    service.orderModel = { countDocuments };
    return { service, countDocuments };
  };
  const meta = {
    ip: '1.2.3.4',
    phoneKey: '01712345678',
    addressKey: 'road 1 dhaka',
  };

  it('lets an order through when every counter is under its cap', async () => {
    const { service } = build({
      open: 4,
      user: 4,
      phone: 2,
      address: 2,
      ip: 4,
    });
    await expect(
      service.assertCheckoutLimits(UID, meta),
    ).resolves.toBeUndefined();
  });

  it('rejects when the phone already ordered 3 times today', async () => {
    const { service } = build({ phone: 3 });
    await expect(service.assertCheckoutLimits(UID, meta)).rejects.toThrow(
      BLOCKED_ORDER_MESSAGE,
    );
  });

  it('skips the IP counter when the IP is unknown', async () => {
    const { service, countDocuments } = build({ ip: 99 });
    await expect(
      service.assertCheckoutLimits(UID, { ...meta, ip: undefined }),
    ).resolves.toBeUndefined();
    expect(countDocuments).not.toHaveBeenCalledWith(
      expect.objectContaining({ 'orderMeta.ip': expect.anything() }),
    );
  });
});
