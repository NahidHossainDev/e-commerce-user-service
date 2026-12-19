jest.mock('uuid', () => ({ v7: () => 'uuid', validate: () => true }));

import { BadRequestException } from '@nestjs/common';
import { AdminOrderController } from './controller/admin-order.controller';
import {
  ADMIN_ORDER_USER_SELECT,
  phoneMatchKey,
  withCustomerSummary,
} from './order-customer.util';
import { OrderService } from './order.service';

const UID = '64b000000000000000000002';
const OTHER = '64b000000000000000000003';

describe('admin order customer summary', () => {
  it('select never includes sensitive fields', () => {
    const fields = ADMIN_ORDER_USER_SELECT.split(' ');
    expect(fields).toEqual([
      'profile.fullName',
      'email',
      'phoneNumber',
      'accountStatus',
    ]);
    expect(ADMIN_ORDER_USER_SELECT).not.toMatch(
      /password|token|otp|secret|refresh/i,
    );
  });

  it('maps a populated user to the safe shape and drops extras', () => {
    const out: any = withCustomerSummary({
      orderId: 'ORD-1',
      userId: {
        _id: UID,
        profile: { fullName: 'Rahim', imageUrl: 'x' },
        email: 'a@b.c',
        phoneNumber: '01711111111',
        accountStatus: 'ACTIVE',
        password: 'hash',
      },
    });
    expect(out.userId).toEqual({
      _id: UID,
      name: 'Rahim',
      email: 'a@b.c',
      phone: '01711111111',
      accountStatus: 'ACTIVE',
    });
  });

  it('leaves a bare id untouched', () => {
    expect(withCustomerSummary({ userId: UID }).userId).toBe(UID);
  });

  it('normalises phones to last 11 digits', () => {
    expect(phoneMatchKey('+880 1711-111111')).toBe('01711111111');
    expect(phoneMatchKey('+৮৮০১৭১১১১১১১১')).toBe('01711111111');
    expect(phoneMatchKey('123')).toBeNull();
  });
});

// Throws if customer history ever touches the blocklist (swapped ctor slots).
const blocklistMustNotBeUsed: any = new Proxy(
  {},
  {
    get: (_t, prop) => {
      throw new Error(`blocklist must not be used: ${String(prop)}`);
    },
  },
);

describe('OrderService admin views', () => {
  const build = (orderModel: any, userModel: any = {}) =>
    new OrderService(
      orderModel,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      userModel,
      blocklistMustNotBeUsed,
      {} as any,
      {} as any,
    );

  it('findOneForAdmin populates userId with the safe select only', async () => {
    const populate = jest.fn();
    const doc = {
      toObject: () => ({
        userId: { _id: UID, profile: { fullName: 'R' }, email: 'e' },
      }),
    };
    const select = jest.fn();
    const q: any = { populate, select };
    select.mockReturnValue(q);
    populate.mockReturnValueOnce(q).mockResolvedValueOnce(doc);
    const svc = build({ findById: jest.fn().mockReturnValue(q) });
    const res: any = await svc.findOneForAdmin('x');
    expect(select).toHaveBeenCalledWith('+adminNotes');
    expect(populate).toHaveBeenNthCalledWith(1, 'addressId');
    expect(populate).toHaveBeenNthCalledWith(
      2,
      'userId',
      ADMIN_ORDER_USER_SELECT,
    );
    expect(res.userId.name).toBe('R');
  });

  it('customer listing does not populate userId', async () => {
    const chain: any = {};
    chain.sort = chain.skip = chain.limit = () => chain;
    chain.populate = jest.fn().mockReturnValue(chain);
    chain.lean = () => chain;
    chain.exec = () => Promise.resolve([]);
    const model: any = {
      find: () => chain,
      countDocuments: () => ({ exec: () => Promise.resolve(0) }),
    };
    await build(model).findAllByUser(UID, {} as any);
    expect(chain.populate).toHaveBeenCalledWith(['addressId']);
  });

  describe('getCustomerHistory', () => {
    it('rejects an invalid id with 400', async () => {
      await expect(build({}).getCustomerHistory('nope')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('maps aggregation results and shared-phone accounts', async () => {
      const first = new Date('2026-01-01');
      const last = new Date('2026-06-01');
      const aggregate = jest
        .fn()
        .mockResolvedValueOnce([
          {
            total: 5,
            delivered: 2,
            deliveryFailed: 1,
            cancelled: 1,
            returned: 0,
            refunded: 0,
            active: 1,
            totalSpent: 3200,
            firstOrderAt: first,
            lastOrderAt: last,
            phones: ['+8801711111111', null],
          },
        ])
        .mockResolvedValueOnce([{ _id: OTHER, orderCount: 3 }]);
      const userModel: any = {
        findById: () => ({
          select: () => ({
            lean: () => Promise.resolve({ phoneNumber: '01822222222' }),
          }),
        }),
        find: () => ({
          select: () => ({
            lean: () =>
              Promise.resolve([{ _id: OTHER, profile: { fullName: 'Karim' } }]),
          }),
        }),
      };
      const res = await build({ aggregate }, userModel).getCustomerHistory(UID);
      expect(res).toEqual({
        userId: UID,
        total: 5,
        delivered: 2,
        deliveryFailed: 1,
        cancelled: 1,
        returned: 0,
        refunded: 0,
        active: 1,
        totalSpent: 3200,
        firstOrderAt: first,
        lastOrderAt: last,
        sharedPhoneAccounts: [{ userId: OTHER, name: 'Karim', orderCount: 3 }],
      });
      // first pipeline: match -> project (slim) -> group
      const [match, project, group] = aggregate.mock.calls[0][0];
      expect(match.$match.userId.toString()).toBe(UID);
      expect(project.$project).toEqual({
        status: 1,
        createdAt: 1,
        'billingInfo.payableAmount': 1,
        'shippingAddress.phoneNumber': 1,
      });
      const g = group.$group;
      const bucket = (k: string) => g[k].$sum.$cond[0].$in[1];
      expect(bucket('active')).toEqual([
        'PENDING',
        'CONFIRMED',
        'PACKED',
        'SHIPPED',
        'RETURN_REQUESTED',
      ]);
      expect(bucket('delivered')).toEqual(['DELIVERED']);
      expect(bucket('deliveryFailed')).toEqual(['DELIVERY_FAILED']);
      expect(bucket('returned')).toEqual(['RETURNED']);
      expect(bucket('cancelled')).toEqual(['CANCELLED']);
      expect(bucket('refunded')).toEqual(['REFUNDED']);
      // spend counts delivered orders only
      expect(g.totalSpent.$sum.$cond[0]).toEqual({
        $eq: ['$status', 'DELIVERED'],
      });
      const phoneStage = aggregate.mock.calls[1][0].find(
        (s: any) => s.$match?._phone,
      );
      expect(phoneStage.$match._phone.$in.sort()).toEqual([
        '01711111111',
        '01822222222',
      ]);
    });

    it('returns zeros when the user has no orders', async () => {
      const userModel: any = {
        findById: () => ({
          select: () => ({ lean: () => Promise.resolve(null) }),
        }),
      };
      const res = await build(
        { aggregate: jest.fn().mockResolvedValue([]) },
        userModel,
      ).getCustomerHistory(UID);
      expect(res.total).toBe(0);
      expect(res.firstOrderAt).toBeNull();
      expect(res.sharedPhoneAccounts).toEqual([]);
    });
  });

  it('controller delegates the static route', async () => {
    const svc: any = { getCustomerHistory: jest.fn().mockResolvedValue({}) };
    await new AdminOrderController(svc).customerHistory(UID);
    expect(svc.getCustomerHistory).toHaveBeenCalledWith(UID);
  });
});
