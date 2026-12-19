// uuid ships ESM only, which jest does not transform here.
jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CodReportQueryDto,
  OrderQueryOptions,
} from './dto/order.query-options.dto';
import {
  dhakaDateKey,
  dhakaRange,
  dhakaStartOfDay,
  parseDhakaDay,
} from './order-time.util';
import { buildOrderService } from './order.spec-helpers';

describe('Dhaka time helpers', () => {
  it('start of day is 18:00Z of the previous UTC day', () => {
    expect(
      dhakaStartOfDay(new Date('2026-12-19T20:00:00Z')).toISOString(),
    ).toBe('2026-12-19T18:00:00.000Z');
    expect(
      dhakaStartOfDay(new Date('2026-12-19T17:59:00Z')).toISOString(),
    ).toBe('2026-12-18T18:00:00.000Z');
  });

  it('dhakaDateKey rolls over at 18:00Z', () => {
    expect(dhakaDateKey(new Date('2026-12-19T17:59:00Z'))).toBe('2026-12-19');
    expect(dhakaDateKey(new Date('2026-12-19T18:00:00Z'))).toBe('2026-12-20');
  });

  it('parses only real calendar days', () => {
    expect(parseDhakaDay('2026-12-01')?.toISOString()).toBe(
      '2026-11-30T18:00:00.000Z',
    );
    expect(parseDhakaDay('2026-02-30')).toBeNull();
    expect(parseDhakaDay('26-1-1')).toBeNull();
  });

  it('range is inclusive, capped at 92 days, ordered', () => {
    const ok: any = dhakaRange('2026-12-30', '2027-01-02');
    expect(ok.days).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(dhakaRange('2026-01-01', '2026-04-02')).toHaveProperty('days'); // 92 days
    expect(dhakaRange('2026-01-01', '2026-04-03')).toHaveProperty('error');
    expect(dhakaRange('2026-02-02', '2026-02-01')).toHaveProperty('error');
    expect(dhakaRange('bad', '2026-02-01')).toHaveProperty('error');
  });
});

describe('query DTO validation', () => {
  const v = async (cls: any, body: object) =>
    (await validate(plainToInstance(cls, body))).map((e) => e.property);

  it('CodReportQueryDto needs YYYY-MM-DD', async () => {
    expect(
      await v(CodReportQueryDto, { from: '2026-12-01', to: '2026-12-02' }),
    ).toEqual([]);
    expect(
      await v(CodReportQueryDto, { from: '12/01/2026', to: '2026-12-02' }),
    ).toContain('from');
    expect(await v(CodReportQueryDto, { from: '2026-12-01' })).toContain('to');
  });

  it('OrderQueryOptions whitelists sort and bounds search', async () => {
    expect(
      await v(OrderQueryOptions, { sort: 'oldest', search: '017' }),
    ).toEqual([]);
    expect(await v(OrderQueryOptions, { sort: 'createdAt' })).toContain('sort');
    expect(await v(OrderQueryOptions, { search: 'x'.repeat(51) })).toContain(
      'search',
    );
  });
});

describe('OrderService.getStats', () => {
  const build = (main: any[], pending = 0, shipped = 0, cod: any[] = []) => {
    const aggregate = jest
      .fn()
      .mockResolvedValueOnce(main)
      .mockResolvedValueOnce(cod);
    const countDocuments = jest
      .fn()
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(shipped);
    return {
      aggregate,
      countDocuments,
      ...buildOrderService({ model: { aggregate, countDocuments } }),
    };
  };

  it('computes the new counters; status-keyed ones use status-led queries', async () => {
    const { service, aggregate, countDocuments } = build(
      [{ todayOrders: 2 }],
      4,
      7,
      [{ total: 12500 }],
    );
    await expect(service.getStats()).resolves.toEqual({
      todayOrders: 2,
      pendingConfirmation: 4,
      shippedOutstanding: 7,
      codToCollect: 12500,
    });
    const group = aggregate.mock.calls[0][0][0].$group;
    for (const key of ['todayOrders', 'todayRevenue']) {
      expect(group).toHaveProperty(key);
    }
    expect(JSON.stringify(group.todayRevenue)).toContain('CANCELLED');
    expect(JSON.stringify(group.todayRevenue)).toContain('DELIVERY_FAILED');
    expect(countDocuments).toHaveBeenNthCalledWith(1, { status: 'PENDING' });
    expect(countDocuments).toHaveBeenNthCalledWith(2, { status: 'SHIPPED' });
    // codToCollect: SHIPPED + COD + not PAID, matched on status first
    const match = aggregate.mock.calls[1][0][0].$match;
    expect(Object.keys(match)[0]).toBe('status');
    expect(match).toEqual({
      status: 'SHIPPED',
      'billingInfo.paymentMethod': 'COD',
      'billingInfo.paymentStatus': { $ne: 'PAID' },
    });
    const boundary = group.todayOrders.$sum.$cond[0].$gte[1];
    expect(boundary.getTime()).toBe(dhakaStartOfDay(new Date()).getTime());
  });

  it('returns zeroed defaults with every key when there are no orders', async () => {
    const { service } = build([]);
    expect(await service.getStats()).toMatchObject({
      totalOrders: 0,
      todayOrders: 0,
      todayRevenue: 0,
      pendingConfirmation: 0,
      shippedOutstanding: 0,
      codToCollect: 0,
      deliveryFailedOrders: 0,
    });
  });
});

describe('OrderService.getCodReport', () => {
  it('rejects bad / reversed / too-long ranges', async () => {
    const { service } = buildOrderService();
    for (const q of [
      { from: '2026-02-30', to: '2026-03-01' },
      { from: '2026-03-02', to: '2026-03-01' },
      { from: '2026-01-01', to: '2026-12-31' },
    ]) {
      await expect(service.getCodReport(q)).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it('fills missing days with zeros and merges facets by Dhaka date', async () => {
    const aggregate = jest.fn().mockResolvedValue([
      {
        delivered: [{ _id: '2026-12-02', count: 3, amount: 3000 }],
        failed: [{ _id: '2026-12-02', count: 1, amount: 500 }],
        cancelled: [{ _id: '2026-12-03', count: 2, amount: 900 }],
      },
    ]);
    const { service } = buildOrderService({ model: { aggregate } });
    const res = await service.getCodReport({
      from: '2026-12-01',
      to: '2026-12-03',
    });
    expect(res).toEqual([
      {
        date: '2026-12-01',
        delivered: 0,
        deliveredAmount: 0,
        failed: 0,
        failedAmount: 0,
        cancelled: 0,
      },
      {
        date: '2026-12-02',
        delivered: 3,
        deliveredAmount: 3000,
        failed: 1,
        failedAmount: 500,
        cancelled: 0,
      },
      {
        date: '2026-12-03',
        delivered: 0,
        deliveredAmount: 0,
        failed: 0,
        failedAmount: 0,
        cancelled: 2,
      },
    ]);
    const pipeline = aggregate.mock.calls[0][0];
    const facet = pipeline[1].$facet;
    expect(Object.keys(facet)).toEqual(['delivered', 'failed', 'cancelled']);
    expect(JSON.stringify(facet.delivered)).toContain('Asia/Dhaka');
    expect(pipeline[0].$match['billingInfo.paymentMethod']).toBe('COD');
    const { $gte, $lt } = facet.delivered[0].$match.deliveredAt;
    expect($gte.toISOString()).toBe('2026-11-30T18:00:00.000Z');
    expect($lt.toISOString()).toBe('2026-12-03T18:00:00.000Z');
  });

  it('works when nothing matches', async () => {
    const { service } = buildOrderService({
      model: {
        aggregate: jest
          .fn()
          .mockResolvedValue([{ delivered: [], failed: [], cancelled: [] }]),
      },
    });
    const res = await service.getCodReport({
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(res).toHaveLength(1);
    expect(res[0].delivered).toBe(0);
  });
});

describe('OrderService.findAllForAdmin queue filters', () => {
  const build = () => {
    const chain: any = {};
    for (const m of ['find', 'sort', 'skip', 'limit', 'populate', 'lean']) {
      chain[m] = jest.fn().mockReturnValue(chain);
    }
    chain.exec = jest.fn().mockResolvedValue([]);
    const model: any = {
      find: jest.fn().mockReturnValue(chain),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: () => Promise.resolve(0) }),
    };
    return { ...buildOrderService({ model }), chain, model };
  };

  it('sort=oldest sorts createdAt ascending, default is newest', async () => {
    const a = build();
    await a.service.findAllForAdmin({
      sort: 'oldest',
      status: 'PENDING',
    } as any);
    expect(a.chain.sort).toHaveBeenCalledWith({ createdAt: 1 });
    expect(a.model.find.mock.calls[0][0]).toEqual({ status: 'PENDING' });

    const b = build();
    await b.service.findAllForAdmin({} as any);
    expect(b.chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('search matches order number or phone tail, regex-escaped', async () => {
    const a = build();
    await a.service.findAllForAdmin({ search: '+880 1711-222333' } as any);
    const filter = a.model.find.mock.calls[0][0];
    expect(filter.$or[0].orderId.$regex).toBe('\\+880 1711-222333');
    expect(filter.$or[1]['shippingAddress.phoneNumber'].$regex).toBe(
      '1711222333',
    );
    expect(Object.keys(filter)).toEqual(['$or']);
  });

  it('unknown query keys never reach the filter', async () => {
    const a = build();
    await a.service.findAllForAdmin({
      status: 'PENDING',
      $where: 'sleep(1000)',
      'billingInfo.payableAmount': { $gt: 0 },
      sort: 'newest',
    } as any);
    expect(a.model.find.mock.calls[0][0]).toEqual({ status: 'PENDING' });
  });
});
