import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from 'src/common/interface';
import {
  assertOrderAmountsAllowed,
  assertPaymentMethodAllowed,
  assertPhoneVerifiedForFirstOrder,
} from './order-policy.config';

describe('order policy', () => {
  const original = process.env.ALLOW_ONLINE_PAYMENTS;
  afterEach(() => {
    if (original === undefined) delete process.env.ALLOW_ONLINE_PAYMENTS;
    else process.env.ALLOW_ONLINE_PAYMENTS = original;
  });

  describe('assertPaymentMethodAllowed', () => {
    it('allows COD', () => {
      expect(() => assertPaymentMethodAllowed(PaymentMethod.COD)).not.toThrow();
    });

    it('rejects online methods by default', () => {
      for (const m of [
        PaymentMethod.BKASH,
        PaymentMethod.SSL,
        PaymentMethod.WALLET,
      ]) {
        expect(() => assertPaymentMethodAllowed(m)).toThrow(
          BadRequestException,
        );
      }
    });

    it('allows online methods when explicitly enabled', () => {
      process.env.ALLOW_ONLINE_PAYMENTS = 'true';
      expect(() =>
        assertPaymentMethodAllowed(PaymentMethod.BKASH),
      ).not.toThrow();
    });
  });

  describe('assertOrderAmountsAllowed', () => {
    const cod = PaymentMethod.COD;

    it('rejects a subtotal below 100 (delivery excluded)', () => {
      // 99 subtotal + 60 delivery = 159 payable, still below the minimum
      expect(() => assertOrderAmountsAllowed(99, 0, 159, cod)).toThrow(
        BadRequestException,
      );
    });

    it('applies the coupon before the minimum check', () => {
      expect(() => assertOrderAmountsAllowed(150, 60, 150, cod)).toThrow(
        BadRequestException,
      );
    });

    it('accepts exactly 100', () => {
      expect(() => assertOrderAmountsAllowed(100, 0, 160, cod)).not.toThrow();
    });

    it('accepts COD up to 5000 including delivery', () => {
      expect(() => assertOrderAmountsAllowed(4940, 0, 5000, cod)).not.toThrow();
    });

    it('rejects COD above 5000', () => {
      expect(() => assertOrderAmountsAllowed(4950, 0, 5010, cod)).toThrow(
        BadRequestException,
      );
    });
  });
});

describe('assertPhoneVerifiedForFirstOrder', () => {
  const original = process.env.REQUIRE_VERIFIED_PHONE;
  afterEach(() => {
    if (original === undefined) delete process.env.REQUIRE_VERIFIED_PHONE;
    else process.env.REQUIRE_VERIFIED_PHONE = original;
  });

  it('does nothing while the flag is off', () => {
    delete process.env.REQUIRE_VERIFIED_PHONE;
    expect(() => assertPhoneVerifiedForFirstOrder(false, false)).not.toThrow();
  });

  it('rejects an unverified first-time customer when on', () => {
    process.env.REQUIRE_VERIFIED_PHONE = 'true';
    expect(() => assertPhoneVerifiedForFirstOrder(false, false)).toThrow(
      BadRequestException,
    );
  });

  it('allows a verified phone or a returning customer when on', () => {
    process.env.REQUIRE_VERIFIED_PHONE = 'true';
    expect(() => assertPhoneVerifiedForFirstOrder(true, false)).not.toThrow();
    expect(() => assertPhoneVerifiedForFirstOrder(false, true)).not.toThrow();
  });
});
