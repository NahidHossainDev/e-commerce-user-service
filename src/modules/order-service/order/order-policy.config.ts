import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from 'src/common/interface';

/**
 * Launch order policy (COD only). One place to tune checkout limits.
 * Set ALLOW_ONLINE_PAYMENTS=true only when a real payment gateway exists.
 */
export const ORDER_POLICY = {
  /** Minimum product subtotal after discounts and coupon, excluding delivery. */
  minSubtotal: 100,
  /** Maximum payable total (incl. delivery) for a COD order. */
  maxCodTotal: 5000,
};

export const allowOnlinePayments = (): boolean =>
  process.env.ALLOW_ONLINE_PAYMENTS === 'true';

/** When true, a customer's first order needs a phone verified by OTP. */
export const requireVerifiedPhone = (): boolean =>
  process.env.REQUIRE_VERIFIED_PHONE === 'true';

export const PHONE_VERIFICATION_REQUIRED_MESSAGE =
  'Please verify your phone number before placing your first order';

/** Throws unless the phone is verified or the customer already has an order. */
export function assertPhoneVerifiedForFirstOrder(
  phoneVerified: boolean,
  hasPriorOrder: boolean,
): void {
  if (!requireVerifiedPhone() || phoneVerified || hasPriorOrder) return;
  throw new BadRequestException(PHONE_VERIFICATION_REQUIRED_MESSAGE);
}

export function assertPaymentMethodAllowed(method: PaymentMethod): void {
  if (method !== PaymentMethod.COD && !allowOnlinePayments()) {
    throw new BadRequestException(
      'Only Cash on Delivery is available right now',
    );
  }
}

export function assertOrderAmountsAllowed(
  discountedSubTotal: number,
  couponDiscount: number,
  payableAmount: number,
  method: PaymentMethod,
): void {
  const subtotal = discountedSubTotal - couponDiscount;
  if (subtotal < ORDER_POLICY.minSubtotal) {
    throw new BadRequestException(
      `Minimum order amount is ৳${ORDER_POLICY.minSubtotal} (excluding delivery charge)`,
    );
  }
  if (
    method === PaymentMethod.COD &&
    payableAmount > ORDER_POLICY.maxCodTotal
  ) {
    throw new BadRequestException(
      `Cash on Delivery orders cannot exceed ৳${ORDER_POLICY.maxCodTotal}. Please reduce the cart.`,
    );
  }
}
