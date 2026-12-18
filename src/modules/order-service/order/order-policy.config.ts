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
