// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { PaymentService } from './payment.service';

const OID = '64b000000000000000000001';
const UID = '64b000000000000000000002';
const OTHER = '64b000000000000000000003';

describe('PaymentService COD-only guard', () => {
  const original = process.env.ALLOW_ONLINE_PAYMENTS;
  let order: any;
  let paymentModel: any;
  let orderModel: any;
  let service: PaymentService;

  const dto = (over: Record<string, any> = {}) =>
    ({
      userId: UID,
      orderId: OID,
      amount: 500,
      paymentMethod: PaymentMethod.BKASH,
      ...over,
    }) as any;

  beforeEach(() => {
    delete process.env.ALLOW_ONLINE_PAYMENTS;
    order = {
      status: OrderStatus.PENDING,
      billingInfo: {
        payableAmount: 500,
        walletUsed: 0,
        cashbackUsed: 0,
        paymentStatus: PaymentStatus.PENDING,
      },
    };
    paymentModel = jest.fn().mockImplementation((d) => ({
      ...d,
      save: jest.fn().mockResolvedValue(d),
    }));
    paymentModel.findOne = jest.fn();
    orderModel = { findOne: jest.fn().mockResolvedValue(order) };
    service = new PaymentService(
      paymentModel,
      orderModel,
      {} as any,
      { emit: jest.fn() } as any,
    );
  });

  afterEach(() => {
    if (original === undefined) delete process.env.ALLOW_ONLINE_PAYMENTS;
    else process.env.ALLOW_ONLINE_PAYMENTS = original;
  });

  it('rejects public initiate while online payments are off', async () => {
    await expect(service.initiatePaymentForUser(UID, dto())).rejects.toThrow(
      BadRequestException,
    );
    expect(orderModel.findOne).not.toHaveBeenCalled();
  });

  it('rejects simulate success/failure while online payments are off', async () => {
    for (const success of [true, false]) {
      await expect(
        service.simulatePayment('TXN', UID, { success }),
      ).rejects.toThrow(BadRequestException);
    }
    expect(paymentModel.findOne).not.toHaveBeenCalled();
  });

  describe('with online payments enabled', () => {
    beforeEach(() => {
      process.env.ALLOW_ONLINE_PAYMENTS = 'true';
    });

    it('rejects an order that is not found / not owned', async () => {
      orderModel.findOne.mockResolvedValue(null);
      await expect(
        service.initiatePaymentForUser(OTHER, dto()),
      ).rejects.toThrow(NotFoundException);
      // ownership is part of the query
      expect(orderModel.findOne.mock.calls[0][0].userId.toString()).toBe(OTHER);
    });

    it('rejects a malformed order id with 400 before querying', async () => {
      await expect(
        service.initiatePaymentForUser(UID, { ...dto(), orderId: 'nope' }),
      ).rejects.toThrow(BadRequestException);
      expect(orderModel.findOne).not.toHaveBeenCalled();
    });

    it('rejects an already paid order', async () => {
      order.billingInfo.paymentStatus = PaymentStatus.PAID;
      await expect(service.initiatePaymentForUser(UID, dto())).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects a zero or mismatched amount', async () => {
      for (const amount of [0, 1, 499]) {
        await expect(
          service.initiatePaymentForUser(UID, dto({ amount })),
        ).rejects.toThrow(/does not match/);
      }
    });

    it('creates the payment when owner, state and amount are right', async () => {
      const p = await service.initiatePaymentForUser(UID, dto());
      expect(p.amount).toBe(500);
    });
  });
});
