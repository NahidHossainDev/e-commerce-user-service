// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException } from '@nestjs/common';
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
    const model: any = { findById: jest.fn().mockResolvedValue(order) };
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
      {} as any,
      {} as any,
      {} as any,
      audit,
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
});
