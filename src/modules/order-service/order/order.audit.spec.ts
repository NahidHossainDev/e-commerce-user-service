// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { OrderStatus, PaymentMethod } from 'src/common/interface';
import { OrderSchema } from './schemas/order.schema';
import { OrderAuditService } from './order-audit.service';
import { ACTOR, buildOrderService } from './order.spec-helpers';
import {
  OrderAuditAction,
  OrderAuditLogSchema,
} from './schemas/order-audit-log.schema';

const OID = '64b000000000000000000001';

const makeOrder = (status: OrderStatus) => ({
  _id: new Types.ObjectId(OID),
  orderId: 'ORD-1',
  userId: { toString: () => 'u1' },
  status,
  items: [],
  shippingAddress: {
    fullName: 'A',
    phoneNumber: '017',
    street: 's',
    city: 'c',
  },
  billingInfo: { payableAmount: 100, paymentMethod: PaymentMethod.COD },
  save: jest.fn().mockResolvedValue(undefined),
});

describe('OrderAuditLog schema', () => {
  it('indexes orderId + createdAt', () => {
    expect(OrderAuditLogSchema.indexes()).toContainEqual([
      { orderId: 1, createdAt: -1 },
      expect.anything(),
    ]);
  });
});

describe('OrderAuditService', () => {
  it('record() joins the given session and stores ids only', async () => {
    const create = jest.fn().mockResolvedValue([]);
    const svc = new OrderAuditService({ create } as any);
    const session: any = {};
    await svc.record(
      {
        orderId: OID,
        action: OrderAuditAction.NOTE_ADDED,
        actorId: ACTOR.id,
        actorRole: ACTOR.role,
        meta: { noteLength: 3 },
      },
      session,
    );
    const [docs, opts] = create.mock.calls[0];
    expect(opts).toEqual({ session });
    expect(docs[0].orderId.toString()).toBe(OID);
    expect(docs[0].actorId.toString()).toBe(ACTOR.id);
    expect(docs[0].meta).toEqual({ noteLength: 3 });
  });

  it('listForOrder() sorts newest first and rejects bad ids', async () => {
    const exec = jest.fn().mockResolvedValue([{ a: 1 }]);
    const chain: any = {};
    chain.sort = jest.fn().mockReturnValue(chain);
    chain.lean = jest.fn().mockReturnValue(chain);
    chain.exec = exec;
    const find = jest.fn().mockReturnValue(chain);
    const svc = new OrderAuditService({ find } as any);
    await expect(svc.listForOrder(OID)).resolves.toEqual([{ a: 1 }]);
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    await expect(svc.listForOrder('x')).rejects.toThrow(NotFoundException);
  });
});

describe('Order schema indexes', () => {
  it('has partial indexes for the COD report date fields', () => {
    const idx = OrderSchema.indexes();
    for (const field of ['deliveredAt', 'deliveryFailedAt', 'cancelledAt']) {
      expect(idx).toContainEqual([
        { [field]: 1 },
        expect.objectContaining({
          partialFilterExpression: { [field]: { $exists: true } },
        }),
      ]);
    }
  });
});

describe('OrderService writes audit entries', () => {
  it('status change is audited in the same transaction/session', async () => {
    const order = makeOrder(OrderStatus.PENDING);
    const { service, audit, session } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await service.updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR);
    const [entry, sess] = audit.record.mock.calls[0];
    expect(entry).toMatchObject({
      action: OrderAuditAction.STATUS_CHANGED,
      fromStatus: OrderStatus.PENDING,
      toStatus: OrderStatus.CONFIRMED,
      actorId: ACTOR.id,
      actorRole: 'ADMIN',
    });
    expect(sess).toBe(session);
    expect(order.save).toHaveBeenCalledWith({ session });
    expect(session.commitTransaction).toHaveBeenCalled();
  });

  it('rolls back (no commit) when the audit write fails', async () => {
    const order = makeOrder(OrderStatus.PENDING);
    const { service, session } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
      audit: { record: jest.fn().mockRejectedValue(new Error('boom')) },
    });
    await expect(
      service.updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR),
    ).rejects.toThrow('Could not complete the update');
    expect(session.abortTransaction).toHaveBeenCalled();
    expect(session.commitTransaction).not.toHaveBeenCalled();
  });

  it('CANCELLED is audited with the cancel transaction', async () => {
    const order = makeOrder(OrderStatus.PENDING);
    const { service, audit, session } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    (service as any).refundCancelledOrderToWallet = jest
      .fn()
      .mockResolvedValue(0);
    await service.updateStatus(
      OID,
      { status: OrderStatus.CANCELLED, reason: 'x' },
      ACTOR,
    );
    const [entry, sess] = audit.record.mock.calls[0];
    expect(entry.toStatus).toBe(OrderStatus.CANCELLED);
    expect(sess).toBe(session);
  });

  it('DELIVERY_FAILED uses its own action, inside the transaction', async () => {
    const order = makeOrder(OrderStatus.SHIPPED);
    const { service, audit, session } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await service.updateStatus(
      OID,
      { status: OrderStatus.DELIVERY_FAILED, reason: 'refused by Rahim' },
      ACTOR,
    );
    const [entry, sess] = audit.record.mock.calls[0];
    expect(entry.action).toBe(OrderAuditAction.DELIVERY_FAILED);
    expect(sess).toBe(session);
    // reason text (may name people) is not copied into the log
    expect(JSON.stringify(entry)).not.toContain('Rahim');
    expect(entry.meta).toEqual({ reasonProvided: true });
  });

  it('a refused transition writes nothing', async () => {
    const order = makeOrder(OrderStatus.DELIVERED);
    const { service, audit } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await expect(
      service.updateStatus(OID, { status: OrderStatus.CONFIRMED }, ACTOR),
    ).rejects.toThrow();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('courier update logs field names + courier/tracking only', async () => {
    const order = makeOrder(OrderStatus.PACKED);
    const { service, audit } = buildOrderService({
      model: { findById: jest.fn().mockResolvedValue(order) },
    });
    await service.updateCourier(
      OID,
      { courierName: 'Pathao', trackingUrl: 'https://t.example.com/secret' },
      ACTOR,
    );
    const [entry] = audit.record.mock.calls[0];
    expect(entry.action).toBe(OrderAuditAction.COURIER_UPDATED);
    expect(entry.meta.fields).toEqual(['courierName', 'trackingUrl']);
    expect(JSON.stringify(entry)).not.toContain('secret');
  });

  it('note add logs only its length, never the text', async () => {
    const q: any = {
      select: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      then: (r: any) => Promise.resolve({}).then(r),
    };
    const { service, audit } = buildOrderService({
      model: {
        updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
        findById: jest.fn().mockReturnValue(q),
      },
    });
    await service.addAdminNote(OID, { note: 'call 01711 first' }, ACTOR);
    const [entry] = audit.record.mock.calls[0];
    expect(entry.action).toBe(OrderAuditAction.NOTE_ADDED);
    expect(entry.meta).toEqual({ noteLength: 16 });
    expect(JSON.stringify(entry)).not.toContain('01711');
  });

  it('address change logs changed field names, not values', async () => {
    const order: any = makeOrder(OrderStatus.CONFIRMED);
    const q: any = { populate: jest.fn().mockResolvedValue(order) };
    const { service, audit } = buildOrderService({
      model: { findById: jest.fn().mockReturnValue(q) },
    });
    await service.updateShippingAddress(
      OID,
      { street: 'Road 5', phoneNumber: '01799999999' },
      ACTOR,
    );
    const [entry] = audit.record.mock.calls[0];
    expect(entry.action).toBe(OrderAuditAction.ADDRESS_UPDATED);
    expect(entry.meta).toEqual({ fields: ['street', 'phoneNumber'] });
    expect(JSON.stringify(entry)).not.toContain('01799');
  });

  it('getAuditLog 404s for unknown orders and delegates otherwise', async () => {
    const exists = jest.fn().mockResolvedValueOnce(null).mockResolvedValue({});
    const { service, audit } = buildOrderService({ model: { exists } });
    await expect(service.getAuditLog(OID)).rejects.toThrow(NotFoundException);
    await service.getAuditLog(OID);
    expect(audit.listForOrder).toHaveBeenCalledWith(OID);
  });
});
