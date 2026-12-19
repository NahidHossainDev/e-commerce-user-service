// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { model, Types } from 'mongoose';
import { AddOrderNoteDto } from './dto/order.dto';
import { buildOrderService } from './order.spec-helpers';
import { Order, OrderSchema } from './schemas/order.schema';

const OID = '64b000000000000000000001';
const ADMIN = '64b0000000000000000000aa';
const actor = { id: ADMIN, role: 'ADMIN' };

describe('AddOrderNoteDto', () => {
  const check = async (note: unknown) =>
    (await validate(plainToInstance(AddOrderNoteDto, { note }))).length;

  it('accepts 1..500 chars (trimmed)', async () => {
    expect(await check('Call before delivery')).toBe(0);
    expect(await check('x'.repeat(500))).toBe(0);
  });
  it('rejects empty, blank, too long and non-strings', async () => {
    expect(await check('')).toBe(1);
    expect(await check('    ')).toBe(1);
    expect(await check('x'.repeat(501))).toBe(1);
    expect(await check(42)).toBe(1);
    expect(await check(undefined)).toBe(1);
  });
});

describe('OrderService.addAdminNote', () => {
  const build = (matchedCount: number, found: any = { _id: OID }) => {
    const query: any = {
      select: jest.fn().mockReturnThis(),
      populate: jest.fn().mockReturnThis(),
      then: (res: any) => Promise.resolve(found).then(res),
    };
    const orderModel = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount }),
      findById: jest.fn().mockReturnValue(query),
    };
    return { orderModel, query, ...buildOrderService({ model: orderModel }) };
  };

  it('pushes the note with author id and reads back with +adminNotes', async () => {
    const { service, orderModel, query } = build(1);
    await service.addAdminNote(OID, { note: '  hello ' }, actor);
    const [filter, update] = orderModel.updateOne.mock.calls[0];
    expect(filter._id.toString()).toBe(OID);
    expect(update.$push.adminNotes.note).toBe('hello');
    expect(update.$push.adminNotes.byUserId.toString()).toBe(ADMIN);
    expect(update.$push.adminNotes.createdAt).toBeInstanceOf(Date);
    expect(query.select).toHaveBeenCalledWith('+adminNotes');
  });

  it('rejects blank notes and unknown orders', async () => {
    const { service } = build(0);
    await expect(
      service.addAdminNote(OID, { note: '   ' }, actor),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.addAdminNote(OID, { note: 'x' }, actor),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.addAdminNote('bad-id', { note: 'x' }, actor),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('adminNotes never reach customers', () => {
  const Model = model('OrderNotesLeakCheck', OrderSchema);

  it('is excluded from queries by default (select: false)', () => {
    expect((OrderSchema.path('adminNotes') as any).options.select).toBe(false);
  });

  it('is stripped from JSON serialisation of an order document', () => {
    const doc = new Model({
      orderId: 'ORD-1',
      userId: new Types.ObjectId(),
      adminNotes: [
        {
          note: 'secret',
          byUserId: new Types.ObjectId(),
          createdAt: new Date(),
        },
      ],
    });
    expect(doc.get('adminNotes')).toHaveLength(1);
    const json = JSON.parse(JSON.stringify(doc));
    expect(json.adminNotes).toBeUndefined();
    expect(JSON.stringify(json)).not.toContain('secret');
  });

  it('a new order has no adminNotes key at all', () => {
    const doc = new Model({ orderId: 'ORD-2', userId: new Types.ObjectId() });
    expect(doc.toObject().adminNotes).toBeUndefined();
  });

  it('customer-facing service reads do not request +adminNotes', async () => {
    const q: any = {
      populate: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      then: (r: any) => Promise.resolve({ orderId: 'ORD-1' }).then(r),
    };
    const orderModel = { findOne: jest.fn().mockReturnValue(q) };
    const { service } = buildOrderService({ model: orderModel });
    await service.getOrderByOrderId(OID, 'ORD-1');
    expect(q.select).not.toHaveBeenCalled();
    expect(Order.name).toBe('Order');
  });
});
