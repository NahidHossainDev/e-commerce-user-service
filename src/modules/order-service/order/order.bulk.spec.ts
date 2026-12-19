// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OrderStatus } from 'src/common/interface';
import { BulkOrderStatusDto } from './dto/order.dto';
import { ACTOR, buildOrderService } from './order.spec-helpers';

const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(24, '0'));

const errs = async (body: object) =>
  (await validate(plainToInstance(BulkOrderStatusDto, body))).map(
    (e) => e.property,
  );

describe('BulkOrderStatusDto', () => {
  it('accepts a valid batch', async () => {
    expect(
      await errs({ orderIds: ids(3), status: 'SHIPPED', reason: ' ok ' }),
    ).toEqual([]);
    expect(await errs({ orderIds: ids(50), status: 'CANCELLED' })).toEqual([]);
  });

  it('rejects empty, >50, duplicate and non-ObjectId ids', async () => {
    expect(await errs({ orderIds: [], status: 'PACKED' })).toContain(
      'orderIds',
    );
    expect(await errs({ orderIds: ids(51), status: 'PACKED' })).toContain(
      'orderIds',
    );
    expect(
      await errs({ orderIds: [ids(1)[0], ids(1)[0]], status: 'PACKED' }),
    ).toContain('orderIds');
    expect(await errs({ orderIds: ['abc'], status: 'PACKED' })).toContain(
      'orderIds',
    );
    expect(await errs({ status: 'PACKED' })).toContain('orderIds');
  });

  it.each(['PENDING', 'DELIVERED', 'DELIVERY_FAILED', 'REFUNDED', 'NOPE'])(
    'rejects status %s via bulk',
    async (status) => {
      expect(await errs({ orderIds: ids(1), status })).toContain('status');
    },
  );

  it('rejects an over-long reason', async () => {
    expect(
      await errs({
        orderIds: ids(1),
        status: 'CANCELLED',
        reason: 'x'.repeat(501),
      }),
    ).toContain('reason');
  });
});

describe('OrderService.bulkUpdateStatus', () => {
  it('reuses updateStatus per order and reports partial failures', async () => {
    const [a, b, c, d] = ids(4);
    const { service } = buildOrderService();
    const spy = jest
      .spyOn(service, 'updateStatus')
      .mockImplementation((id: string) => {
        if (id === b) {
          throw new BadRequestException(
            'Cannot change order status from DELIVERED to PACKED',
          );
        }
        if (id === c) throw new NotFoundException('Order not found');
        if (id === d) throw new Error('mongo exploded: secret-host');
        return Promise.resolve({} as any);
      });

    const res = await service.bulkUpdateStatus(
      { orderIds: [a, b, c, d], status: OrderStatus.PACKED, reason: 'r' },
      ACTOR,
    );

    expect(spy).toHaveBeenCalledTimes(4); // batch never aborted
    expect(spy).toHaveBeenCalledWith(
      a,
      { status: OrderStatus.PACKED, reason: 'r' },
      ACTOR,
    );
    expect(res).toEqual([
      { orderId: a, ok: true },
      {
        orderId: b,
        ok: false,
        error: 'Cannot change order status from DELIVERED to PACKED',
      },
      { orderId: c, ok: false, error: 'Order not found' },
      {
        orderId: d,
        ok: false,
        error: 'Unexpected error while updating this order',
      },
    ]);
    expect(JSON.stringify(res)).not.toContain('secret-host');
  });

  it('applies the real transition map (no duplicate) per order', async () => {
    const [ok, bad] = ids(2);
    const make = (status: OrderStatus, _id: string) => ({
      _id,
      orderId: 'O',
      userId: { toString: () => 'u' },
      status,
      items: [],
      billingInfo: {},
      save: jest.fn().mockResolvedValue(undefined),
    });
    const docs: any = {
      [ok]: make(OrderStatus.CONFIRMED, ok),
      [bad]: make(OrderStatus.DELIVERED, bad),
    };
    const { service } = buildOrderService({
      model: { findById: jest.fn((id: string) => Promise.resolve(docs[id])) },
    });
    const res = await service.bulkUpdateStatus(
      { orderIds: [bad, ok], status: OrderStatus.PACKED },
      ACTOR,
    );
    expect(res[0]).toMatchObject({ orderId: bad, ok: false });
    expect(res[0].error).toContain('DELIVERED to PACKED');
    expect(res[1]).toEqual({ orderId: ok, ok: true });
    expect(docs[ok].status).toBe(OrderStatus.PACKED);
    expect(docs[bad].save).not.toHaveBeenCalled();
  });
});
