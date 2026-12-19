// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import {
  BadRequestException,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from 'src/common/interface';
import { ACTOR, buildOrderService } from './order.spec-helpers';
import { OrderAuditAction } from './schemas/order-audit-log.schema';

const OID = '64b000000000000000000001';

const labelled = (label: string) =>
  Object.assign(new Error('WriteConflict: raw mongo text'), {
    errorLabels: [label],
  });

const makeOrder = (status = OrderStatus.PENDING) => ({
  _id: new Types.ObjectId(OID),
  orderId: 'ORD-1',
  userId: { toString: () => 'u1' },
  status,
  items: [],
  billingInfo: {
    payableAmount: 100,
    paymentMethod: PaymentMethod.COD,
    paymentStatus: PaymentStatus.PENDING,
  },
  save: jest.fn().mockResolvedValue(undefined),
});

const withOrder = (order: any, extra: any = {}) =>
  buildOrderService({
    model: { findById: jest.fn().mockResolvedValue(order) },
    ...extra,
  });

describe('inTransaction resilience', () => {
  it('retries the whole body once on a transient error, then succeeds', async () => {
    const order = makeOrder();
    order.save
      .mockRejectedValueOnce(labelled('TransientTransactionError'))
      .mockResolvedValue(undefined);
    const { service, audit, connection, session } = withOrder(order);
    const res = await service.updateStatus(
      OID,
      { status: OrderStatus.CONFIRMED },
      ACTOR,
    );
    expect(res.status).toBe(OrderStatus.CONFIRMED);
    expect(connection.startSession).toHaveBeenCalledTimes(2);
    expect(order.save).toHaveBeenCalledTimes(2);
    expect(audit.record).toHaveBeenCalledTimes(1); // first attempt died before audit
    expect(session.abortTransaction).toHaveBeenCalledTimes(1);
    expect(session.commitTransaction).toHaveBeenCalledTimes(1);
  });

  it('restores in-memory order state before retrying a cancel', async () => {
    const order = makeOrder(OrderStatus.PENDING);
    order.billingInfo.paymentMethod = PaymentMethod.SSL;
    order.billingInfo.paymentStatus = PaymentStatus.PAID;
    const { service, emitter } = withOrder(order);
    const refunds: PaymentStatus[] = [];
    (service as any).refundCancelledOrderToWallet = jest.fn((o: any) => {
      refunds.push(o.billingInfo.paymentStatus); // must be PAID on every attempt
      o.billingInfo.paymentStatus = PaymentStatus.REFUNDED;
      return Promise.resolve(100);
    });
    order.save
      .mockRejectedValueOnce(labelled('TransientTransactionError'))
      .mockResolvedValue(undefined);
    await service.updateStatus(
      OID,
      { status: OrderStatus.CANCELLED, reason: 'x' },
      ACTOR,
    );
    expect(refunds).toEqual([PaymentStatus.PAID, PaymentStatus.PAID]);
    // events for the status change fire once, after commit
    const statusEvents = emitter.emit.mock.calls.filter(
      (c: any[]) => c[0] === 'order.status_updated',
    );
    expect(statusEvents).toHaveLength(1);
  });

  it('persistent transient error -> generic 503, original logged not leaked', async () => {
    const order = makeOrder();
    order.save.mockRejectedValue(labelled('TransientTransactionError'));
    const { service, connection } = withOrder(order);
    const err: any = await service
      .updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.message).not.toContain('WriteConflict');
    expect(connection.startSession).toHaveBeenCalledTimes(2);
  });

  it('non-transient mongo error -> generic 500 without raw message, no retry', async () => {
    const order = makeOrder();
    order.save.mockRejectedValue(new Error('Document failed validation'));
    const { service, connection } = withOrder(order);
    const err: any = await service
      .updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR)
      .catch((e) => e);
    expect(err).toBeInstanceOf(InternalServerErrorException);
    expect(err.message).not.toContain('validation');
    expect(connection.startSession).toHaveBeenCalledTimes(1);
  });

  it('HttpExceptions from the body pass through untouched', async () => {
    const order = makeOrder();
    const { service } = withOrder(order, {
      audit: {
        record: jest.fn().mockRejectedValue(new BadRequestException('nope')),
      },
    });
    await expect(
      service.updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR),
    ).rejects.toThrow('nope');
  });

  it('a failing abort does not mask the original error', async () => {
    const order = makeOrder();
    order.save.mockRejectedValue(new BadRequestException('original'));
    const { service, session } = withOrder(order);
    session.abortTransaction.mockRejectedValue(new Error('abort blew up'));
    await expect(
      service.updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR),
    ).rejects.toThrow('original');
    expect(session.endSession).toHaveBeenCalled();
  });

  it('retries the commit once on UnknownTransactionCommitResult', async () => {
    const order = makeOrder();
    const { service, session } = withOrder(order);
    session.commitTransaction
      .mockRejectedValueOnce(labelled('UnknownTransactionCommitResult'))
      .mockResolvedValue(undefined);
    await service.updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR);
    expect(session.commitTransaction).toHaveBeenCalledTimes(2);
    expect(order.save).toHaveBeenCalledTimes(1); // body not re-run
  });
});

describe('updatePaymentStatus audit', () => {
  it('PAID on a PENDING order audits status + payment change in the transaction', async () => {
    const order = makeOrder(OrderStatus.PENDING);
    const { service, audit, session, emitter } = withOrder(order);
    const res = await service.updatePaymentStatus(
      OID,
      { status: PaymentStatus.PAID, transactionId: 'T1' },
      ACTOR,
    );
    expect(res.status).toBe(OrderStatus.CONFIRMED);
    const [entry, sess] = audit.record.mock.calls[0];
    expect(entry).toMatchObject({
      action: OrderAuditAction.PAYMENT_STATUS_UPDATED,
      fromStatus: OrderStatus.PENDING,
      toStatus: OrderStatus.CONFIRMED,
      actorId: ACTOR.id,
      meta: { fromPaymentStatus: 'PENDING', toPaymentStatus: 'PAID' },
    });
    expect(JSON.stringify(entry)).not.toContain('T1');
    expect(sess).toBe(session);
    expect(order.save).toHaveBeenCalledWith({ session });
    expect(emitter.emit).toHaveBeenCalled();
  });

  it('omits from/toStatus when the order status does not change', async () => {
    const order = makeOrder(OrderStatus.SHIPPED);
    const { service, audit } = withOrder(order);
    await service.updatePaymentStatus(
      OID,
      { status: PaymentStatus.FAILED, failureReason: 'x' },
      ACTOR,
    );
    const [entry] = audit.record.mock.calls[0];
    expect(entry.fromStatus).toBeUndefined();
    expect(entry.toStatus).toBeUndefined();
    expect(entry.meta.toPaymentStatus).toBe('FAILED');
  });

  it('404s on unknown / malformed ids and writes nothing', async () => {
    const { service, audit } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(null) },
    });
    await expect(
      service.updatePaymentStatus(OID, { status: PaymentStatus.PAID }, ACTOR),
    ).rejects.toThrow('Order not found');
    await expect(
      service.updatePaymentStatus('bad', { status: PaymentStatus.PAID }, ACTOR),
    ).rejects.toThrow('Order not found');
    expect(audit.record).not.toHaveBeenCalled();
  });
});
