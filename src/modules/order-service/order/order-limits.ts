import { BadRequestException } from '@nestjs/common';
import { OrderStatus } from 'src/common/interface';
import { BLOCKED_ORDER_MESSAGE } from '../blocklist/blocklist.service';

/**
 * COD abuse limits (owner decision, Dec 2026). Counters are plain Mongo counts
 * taken just before the checkout transaction, so two simultaneous requests can
 * overshoot a cap by one. That is acceptable for abuse control.
 */
export const ORDER_LIMITS = {
  /** Orders still on their way (not yet delivered, failed or cancelled). */
  maxOpenOrdersPerUser: 5,
  /** Orders placed per Dhaka calendar day, including cancelled ones. */
  maxPerUserPerDay: 5,
  maxPerPhonePerDay: 3,
  maxPerAddressPerDay: 3,
  maxPerIpPerDay: 5,
  /** Payable total above this is flagged for a confirmation call. */
  highValueThreshold: 3000,
  newAccountHours: 24,
  sharedAddressDays: 30,
};

export const OPEN_ORDER_STATUSES = [
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
];

export enum OrderRiskFlag {
  FIRST_ORDER = 'FIRST_ORDER',
  HIGH_VALUE = 'HIGH_VALUE',
  NEW_ACCOUNT = 'NEW_ACCOUNT',
  PREV_FAILED = 'PREV_FAILED',
  SHARED_ADDRESS = 'SHARED_ADDRESS',
  NO_VERIFIED_PHONE = 'NO_VERIFIED_PHONE',
}

export const TOO_MANY_OPEN_ORDERS_MESSAGE =
  'You have too many orders in progress. Please wait for them to be delivered or cancel one first.';
export const DAILY_ORDER_LIMIT_MESSAGE =
  'You have reached the daily order limit. Please try again tomorrow.';

export interface LimitCounts {
  openOrders: number;
  userToday: number;
  phoneToday: number;
  addressToday: number;
  /** undefined when the client IP is unknown (cap is skipped). */
  ipToday?: number;
}

/**
 * Throws when a cap is reached. Per-user caps say why (the customer can act on
 * it); phone/address/IP caps use the neutral message so nothing is revealed.
 */
export function assertWithinOrderLimits(c: LimitCounts): void {
  if (c.openOrders >= ORDER_LIMITS.maxOpenOrdersPerUser) {
    throw new BadRequestException(TOO_MANY_OPEN_ORDERS_MESSAGE);
  }
  if (c.userToday >= ORDER_LIMITS.maxPerUserPerDay) {
    throw new BadRequestException(DAILY_ORDER_LIMIT_MESSAGE);
  }
  if (
    c.phoneToday >= ORDER_LIMITS.maxPerPhonePerDay ||
    c.addressToday >= ORDER_LIMITS.maxPerAddressPerDay ||
    (c.ipToday !== undefined && c.ipToday >= ORDER_LIMITS.maxPerIpPerDay)
  ) {
    throw new BadRequestException(BLOCKED_ORDER_MESSAGE);
  }
}

export interface RiskInput {
  payableAmount: number;
  priorOrders: number;
  accountCreatedAt?: Date;
  phoneVerified: boolean;
  /** DELIVERY_FAILED orders of this user or on this phone. */
  previousFailures: number;
  /** Orders from other accounts to the same address in the recent window. */
  otherUsersAtAddress: number;
  now?: Date;
}

export function computeRiskFlags(i: RiskInput): OrderRiskFlag[] {
  const flags: OrderRiskFlag[] = [];
  const now = (i.now ?? new Date()).getTime();
  if (i.priorOrders === 0) flags.push(OrderRiskFlag.FIRST_ORDER);
  if (i.payableAmount > ORDER_LIMITS.highValueThreshold) {
    flags.push(OrderRiskFlag.HIGH_VALUE);
  }
  if (
    i.accountCreatedAt &&
    now - i.accountCreatedAt.getTime() <
      ORDER_LIMITS.newAccountHours * 3600 * 1000
  ) {
    flags.push(OrderRiskFlag.NEW_ACCOUNT);
  }
  if (i.previousFailures > 0) flags.push(OrderRiskFlag.PREV_FAILED);
  if (i.otherUsersAtAddress > 0) flags.push(OrderRiskFlag.SHARED_ADDRESS);
  if (!i.phoneVerified) flags.push(OrderRiskFlag.NO_VERIFIED_PHONE);
  return flags;
}
