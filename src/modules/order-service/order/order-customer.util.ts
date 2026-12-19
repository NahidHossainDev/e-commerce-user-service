/** Only these user fields are ever loaded for the admin order views. */
export const ADMIN_ORDER_USER_SELECT =
  'profile.fullName email phoneNumber accountStatus';

export interface OrderCustomerSummary {
  _id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  accountStatus: string | null;
}

/**
 * Turns a populated user document into the safe summary shape. Returns the
 * input untouched when the user was not populated (bare id) or is missing.
 */
export function toCustomerSummary(user: any): any {
  if (!user || typeof user !== 'object' || user._bsontype === 'ObjectId') {
    return user;
  }
  if (!('email' in user || 'profile' in user || 'phoneNumber' in user)) {
    return user; // plain id-like object
  }
  return {
    _id: user._id,
    name: user.profile?.fullName ?? null,
    email: user.email ?? null,
    phone: user.phoneNumber ?? null,
    accountStatus: user.accountStatus ?? null,
  };
}

/** Normalises an order (lean object or document) for admin responses. */
export function withCustomerSummary<T>(order: T): T {
  if (!order) return order;
  const plain: any =
    typeof (order as any).toObject === 'function'
      ? (order as any).toObject()
      : { ...(order as any) };
  plain.userId = toCustomerSummary(plain.userId);
  return plain;
}

/** Last 11 digits of a phone number, or null when too short to be meaningful. */
export function normalizePhone(raw?: string | null): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-11) : null;
}
