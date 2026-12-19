// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { InventoryEvents } from 'src/common/events/inventory.events';
import { InventoryTransactionType } from 'src/common/events/inventory.events';
import { OrderEvents } from 'src/common/events/order.events';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { validateRefundEligibility } from '../refund/refund.helpers';
import { OrderService } from './order.service';
import { ACTOR } from './order.spec-helpers';

const OID = '64b000000000000000000001';
const UID = '64b000000000000000000002';
const COUPON = '64b000000000000000000003';

const makeOrder = (status: OrderStatus) => {
  const order: any = {
    _id: OID,
    orderId: 'ORD-1',
    userId: { toString: () => UID },
    status,
    items: [
      { productId: { toString: () => 'p1' }, quantity: 2, variantSku: 'S1' },
      { productId: { toString: () => 'p2' }, quantity: 1 },
    ],
    billingInfo: {
      payableAmount: 1000,
      paymentStatus: PaymentStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      appliedCouponId: { toString: () => COUPON },
    },
    save: jest.fn().mockResolvedValue(undefined),
  };
  return order;
};

describe('OrderService DELIVERY_FAILED', () => {
  let order: any;
  let service: OrderService;
  let emitter: any;
  let couponService: any;
  let session: any;
  let audit: any;
  let wallet: any;
  let model: any;
  let refundModel: any;
  let refundExists: any;

  const build = (status: OrderStatus) => {
    order = makeOrder(status);
    emitter = { emitAsync: jest.fn().mockResolvedValue([]), emit: jest.fn() };
    couponService = { decrementUsage: jest.fn().mockResolvedValue(undefined) };
    session = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      abortTransaction: jest.fn().mockResolvedValue(undefined),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    wallet = { creditRefund: jest.fn().mockResolvedValue(undefined) };
    model = { findById: jest.fn().mockResolvedValue(order) };
    refundExists = null;
    refundModel = {
      exists: jest.fn().mockImplementation(() => ({
        session: jest.fn().mockImplementation(() => Promise.resolve(refundExists)),
      })),
    };
    const connection: any = {
      startSession: jest.fn().mockResolvedValue(session),
    };
    service = new OrderService(
      model,
      {} as any,
      couponService,
      {} as any,
      emitter,
      connection,
      wallet,
      {} as any,
      {} as any,
      audit,
      refundModel,
    );
  };

  it('SHIPPED -> DELIVERY_FAILED restores stock, coupon and fails payment', async () => {
    build(OrderStatus.SHIPPED);
    const result = await service.updateStatus(
      OID,
      {
        status: OrderStatus.DELIVERY_FAILED,
        reason: '  Customer refused  ',
      },
      ACTOR,
    );

    expect(result.status).toBe(OrderStatus.DELIVERY_FAILED);
    expect(order.deliveryFailureReason).toBe('Customer refused');
    expect(order.deliveryFailedAt).toBeInstanceOf(Date);
    expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.FAILED);
    expect(order.billingInfo.paymentFailureReason).toContain(
      'Customer refused',
    );

    const stockCalls = emitter.emitAsync.mock.calls.filter(
      (c: any[]) => c[0] === InventoryEvents.ADJUST_STOCK,
    );
    expect(stockCalls).toHaveLength(2);
    expect(stockCalls[0][1]).toMatchObject({
      productId: 'p1',
      quantity: 2,
      type: InventoryTransactionType.RETURN,
      variantSku: 'S1',
      session,
    });
    expect(stockCalls[1][1]).toMatchObject({ productId: 'p2', quantity: 1 });

    expect(order.save).toHaveBeenCalledWith({ session });
    expect(session.commitTransaction).toHaveBeenCalled();
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(couponService.decrementUsage).toHaveBeenCalledWith(COUPON, UID, OID);
  });

  it('does not count as a sale (no ORDER_DELIVERED, no deliveredAt)', async () => {
    build(OrderStatus.SHIPPED);
    await service.updateStatus(
      OID,
      {
        status: OrderStatus.DELIVERY_FAILED,
        reason: 'Unreachable',
      },
      ACTOR,
    );
    const events = emitter.emit.mock.calls.map((c: any[]) => c[0]);
    expect(events).not.toContain(OrderEvents.ORDER_DELIVERED);
    expect(events).toContain(OrderEvents.ORDER_STATUS_UPDATED);
    expect(order.deliveredAt).toBeUndefined();
    const payload = emitter.emit.mock.calls.find(
      (c: any[]) => c[0] === OrderEvents.ORDER_STATUS_UPDATED,
    )[1];
    expect(payload).toMatchObject({
      status: OrderStatus.DELIVERY_FAILED,
      reason: 'Unreachable',
    });
  });

  it.each([undefined, '', '   '])(
    'rejects a missing reason (%p)',
    async (r) => {
      build(OrderStatus.SHIPPED);
      await expect(
        service.updateStatus(
          OID,
          {
            status: OrderStatus.DELIVERY_FAILED,
            reason: r as any,
          },
          ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(order.save).not.toHaveBeenCalled();
      expect(emitter.emitAsync).not.toHaveBeenCalled();
    },
  );

  it.each([
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.PACKED,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
  ])('rejects %s -> DELIVERY_FAILED', async (from) => {
    build(from);
    await expect(
      service.updateStatus(
        OID,
        {
          status: OrderStatus.DELIVERY_FAILED,
          reason: 'x',
        },
        ACTOR,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(order.save).not.toHaveBeenCalled();
  });

  it.each(Object.values(OrderStatus))(
    'rejects DELIVERY_FAILED -> %s (terminal)',
    async (to) => {
      build(OrderStatus.DELIVERY_FAILED);
      await expect(
        service.updateStatus(OID, { status: to, reason: 'x' }, ACTOR),
      ).rejects.toThrow(BadRequestException);
      expect(order.save).not.toHaveBeenCalled();
    },
  );

  it('aborts the transaction and skips coupon restore when stock restore fails', async () => {
    build(OrderStatus.SHIPPED);
    emitter.emitAsync.mockRejectedValue(new Error('boom'));
    await expect(
      service.updateStatus(
        OID,
        {
          status: OrderStatus.DELIVERY_FAILED,
          reason: 'x',
        },
        ACTOR,
      ),
    ).rejects.toThrow('Could not complete the update');
    expect(session.abortTransaction).toHaveBeenCalled();
    expect(couponService.decrementUsage).not.toHaveBeenCalled();
  });

  it('refund requests are not allowed for DELIVERY_FAILED orders', () => {
    expect(() =>
      validateRefundEligibility({
        status: OrderStatus.DELIVERY_FAILED,
      } as any),
    ).toThrow(BadRequestException);
  });

  const fail = () =>
    service.updateStatus(
      OID,
      { status: OrderStatus.DELIVERY_FAILED, reason: 'refused' },
      ACTOR,
    );

  /** A second copy of the order as the DB holds it inside the transaction. */
  const freshCopy = (over: any = {}) => {
    const copy = makeOrder(order.status);
    copy.billingInfo = { ...order.billingInfo, ...(over.billingInfo ?? {}) };
    const { billingInfo: _b, ...rest } = over;
    return Object.assign(copy, rest);
  };

  describe('guards inside the transaction', () => {
    it('re-reads the order with the session and 409s when no longer SHIPPED', async () => {
      build(OrderStatus.SHIPPED);
      const fresh = freshCopy({ status: OrderStatus.DELIVERED });
      model.findById
        .mockResolvedValueOnce(order) // initial load
        .mockResolvedValueOnce(fresh);
      await expect(fail()).rejects.toThrow(ConflictException);
      expect(model.findById).toHaveBeenLastCalledWith(order._id, null, {
        session,
      });
      expect(session.abortTransaction).toHaveBeenCalled();
      expect(emitter.emitAsync).not.toHaveBeenCalled();
      expect(order.save).not.toHaveBeenCalled();
      expect(fresh.save).not.toHaveBeenCalled();
      expect(couponService.decrementUsage).not.toHaveBeenCalled();
    });

    it('400s when money was already refunded', async () => {
      build(OrderStatus.SHIPPED);
      model.findById
        .mockResolvedValueOnce(order)
        .mockResolvedValueOnce(freshCopy({ totalRefundedAmount: 50 }));
      await expect(fail()).rejects.toThrow(BadRequestException);
      expect(emitter.emitAsync).not.toHaveBeenCalled();
      expect(wallet.creditRefund).not.toHaveBeenCalled();
    });

    it.each([
      ['PENDING_APPROVAL'],
      ['APPROVED'],
      ['PROCESSING'],
      ['COMPLETED'],
    ])('400s when a %s refund exists', async (status) => {
      build(OrderStatus.SHIPPED);
      refundExists = { _id: 'r1' };
      await expect(fail()).rejects.toThrow(/open or completed refund/);
      const filter = refundModel.exists.mock.calls[0][0];
      expect(filter.orderId).toBe(OID);
      expect(filter.status.$in).toContain(status);
      expect(filter.status.$in).not.toContain('REJECTED');
      expect(filter.status.$in).not.toContain('CANCELLED');
      expect(filter.status.$in).not.toContain('FAILED');
      expect(emitter.emitAsync).not.toHaveBeenCalled();
      expect(order.save).not.toHaveBeenCalled();
    });

    it('allows it when the order only has rejected/cancelled refund requests', async () => {
      build(OrderStatus.SHIPPED);
      order.hasRefund = true; // flag is never cleared by the refund module
      order.refundIds = ['r1'];
      refundExists = null; // no refund in a blocking status
      const res = await fail();
      expect(res.status).toBe(OrderStatus.DELIVERY_FAILED);
    });
  });

  it('409s a stale DELIVERED save after DELIVERY_FAILED committed (no ORDER_DELIVERED)', async () => {
    build(OrderStatus.SHIPPED);
    // Loaded as SHIPPED, validated for DELIVERED, but the DB now says failed.
    model.findById
      .mockResolvedValueOnce(order)
      .mockResolvedValueOnce(
        freshCopy({ status: OrderStatus.DELIVERY_FAILED }),
      );
    await expect(
      service.updateStatus(OID, { status: OrderStatus.DELIVERED }, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(order.save).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    const events = emitter.emit.mock.calls.map((c: any[]) => c[0]);
    expect(events).not.toContain(OrderEvents.ORDER_DELIVERED);
    expect(events).not.toContain(OrderEvents.ORDER_STATUS_UPDATED);
  });

  it('409s a stale cancel when the order moved on', async () => {
    build(OrderStatus.CONFIRMED);
    model.findById
      .mockResolvedValueOnce(order)
      .mockResolvedValueOnce(freshCopy({ status: OrderStatus.SHIPPED }));
    await expect(
      service.updateStatus(OID, { status: OrderStatus.CANCELLED }, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(emitter.emitAsync).not.toHaveBeenCalled();
    expect(couponService.decrementUsage).not.toHaveBeenCalled();
  });

  it('uses the fresh billing for the refund when a payment landed in between', async () => {
    build(OrderStatus.SHIPPED);
    // stale: online order, nothing paid yet, wallet 200
    order.billingInfo = {
      payableAmount: 1000,
      walletUsed: 200,
      paymentMethod: PaymentMethod.SSL,
      paymentStatus: PaymentStatus.PENDING,
    };
    const fresh = freshCopy({
      billingInfo: { paymentStatus: PaymentStatus.PAID },
    });
    model.findById.mockResolvedValueOnce(order).mockResolvedValueOnce(fresh);
    const res = await fail();
    expect(wallet.creditRefund).toHaveBeenCalledWith(
      UID,
      1000,
      'ORDER-DELIVERY-FAILED-ORD-1',
      session,
    );
    expect(fresh.billingInfo.paymentStatus).toBe(PaymentStatus.REFUNDED);
    expect(fresh.save).toHaveBeenCalledWith({ session });
    expect(order.save).not.toHaveBeenCalled();
    expect(res).toBe(fresh);
  });

  describe('prepaid money', () => {
    it('COD with nothing prepaid credits no wallet and fails payment', async () => {
      build(OrderStatus.SHIPPED);
      await fail();
      expect(wallet.creditRefund).not.toHaveBeenCalled();
      expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.FAILED);
    });

    it('returns walletUsed + cashbackUsed to the wallet in the transaction', async () => {
      build(OrderStatus.SHIPPED);
      order.billingInfo.walletUsed = 100;
      order.billingInfo.cashbackUsed = 50;
      await fail();
      expect(wallet.creditRefund).toHaveBeenCalledWith(
        UID,
        150,
        'ORDER-DELIVERY-FAILED-ORD-1',
        session,
      );
      expect(order.totalRefundedAmount).toBe(150);
      // COD portion was never collected
      expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.FAILED);
      const payload = emitter.emit.mock.calls.find(
        (c: any[]) => c[0] === OrderEvents.ORDER_STATUS_UPDATED,
      )[1];
      expect(payload.refundedToWallet).toBe(150);
    });

    it('returns a PAID online payment plus wallet portion and marks REFUNDED', async () => {
      build(OrderStatus.SHIPPED);
      order.billingInfo.paymentMethod = PaymentMethod.SSL;
      order.billingInfo.paymentStatus = PaymentStatus.PAID;
      order.billingInfo.walletUsed = 200;
      await fail();
      expect(wallet.creditRefund).toHaveBeenCalledWith(
        UID,
        1000,
        'ORDER-DELIVERY-FAILED-ORD-1',
        session,
      );
      expect(order.billingInfo.paymentStatus).toBe(PaymentStatus.REFUNDED);
    });

    it('aborts everything when the wallet credit fails', async () => {
      build(OrderStatus.SHIPPED);
      order.billingInfo.walletUsed = 100;
      wallet.creditRefund.mockRejectedValue(new Error('db'));
      await expect(fail()).rejects.toThrow();
      expect(session.abortTransaction).toHaveBeenCalled();
      expect(couponService.decrementUsage).not.toHaveBeenCalled();
    });
  });

  it('a coupon restore error after commit does not fail the request', async () => {
    build(OrderStatus.SHIPPED);
    couponService.decrementUsage.mockRejectedValue(new Error('coupon down'));
    const result = await fail();
    expect(result.status).toBe(OrderStatus.DELIVERY_FAILED);
    expect(session.commitTransaction).toHaveBeenCalled();
  });
});
