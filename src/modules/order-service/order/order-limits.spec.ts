import { BadRequestException } from '@nestjs/common';
import {
  assertWithinOrderLimits,
  computeRiskFlags,
  DAILY_ORDER_LIMIT_MESSAGE,
  LimitCounts,
  OrderRiskFlag,
  TOO_MANY_OPEN_ORDERS_MESSAGE,
} from './order-limits';
import { BLOCKED_ORDER_MESSAGE } from '../blocklist/blocklist.service';

const ok: LimitCounts = {
  openOrders: 0,
  userToday: 0,
  phoneToday: 0,
  addressToday: 0,
  ipToday: 0,
};
const messageOf = (c: LimitCounts) => {
  try {
    assertWithinOrderLimits(c);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).message;
  }
  return null;
};

describe('assertWithinOrderLimits', () => {
  it('allows an order under every cap', () => {
    expect(
      messageOf({
        ...ok,
        openOrders: 4,
        userToday: 4,
        phoneToday: 2,
        addressToday: 2,
        ipToday: 4,
      }),
    ).toBeNull();
  });

  it('rejects the 6th open order and the 6th order of the day, with reasons', () => {
    expect(messageOf({ ...ok, openOrders: 5 })).toBe(
      TOO_MANY_OPEN_ORDERS_MESSAGE,
    );
    expect(messageOf({ ...ok, userToday: 5 })).toBe(DAILY_ORDER_LIMIT_MESSAGE);
  });

  it('uses the neutral message for the phone, address and IP caps', () => {
    expect(messageOf({ ...ok, phoneToday: 3 })).toBe(BLOCKED_ORDER_MESSAGE);
    expect(messageOf({ ...ok, addressToday: 3 })).toBe(BLOCKED_ORDER_MESSAGE);
    expect(messageOf({ ...ok, ipToday: 5 })).toBe(BLOCKED_ORDER_MESSAGE);
  });

  it('skips the IP cap when the IP is unknown', () => {
    expect(messageOf({ ...ok, ipToday: undefined })).toBeNull();
  });
});

describe('computeRiskFlags', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  const clean = {
    payableAmount: 500,
    priorOrders: 3,
    accountCreatedAt: new Date('2026-01-01T00:00:00Z'),
    phoneVerified: true,
    previousFailures: 0,
    otherUsersAtAddress: 0,
    now,
  };

  it('returns no flags for an established, verified customer', () => {
    expect(computeRiskFlags(clean)).toEqual([]);
  });

  it('flags a first order on a brand-new account without a verified phone', () => {
    const flags = computeRiskFlags({
      ...clean,
      priorOrders: 0,
      accountCreatedAt: new Date('2026-12-20T09:00:00Z'),
      phoneVerified: false,
    });
    expect(flags).toEqual([
      OrderRiskFlag.FIRST_ORDER,
      OrderRiskFlag.NEW_ACCOUNT,
      OrderRiskFlag.NO_VERIFIED_PHONE,
    ]);
  });

  it('flags high value only above 3000, previous failures and shared addresses', () => {
    expect(computeRiskFlags({ ...clean, payableAmount: 3000 })).toEqual([]);
    expect(
      computeRiskFlags({
        ...clean,
        payableAmount: 3001,
        previousFailures: 1,
        otherUsersAtAddress: 2,
      }),
    ).toEqual([
      OrderRiskFlag.HIGH_VALUE,
      OrderRiskFlag.PREV_FAILED,
      OrderRiskFlag.SHARED_ADDRESS,
    ]);
  });
});
