import type { Request } from 'express';
import { UserDocument } from 'src/modules/user-service/user/user.schema';
import { CheckoutDto } from '../dto/order.dto';
import { OrderService } from '../order.service';
import { OrderController } from './order.controller';

jest.mock('../order.service', () => ({ OrderService: class {} }));
jest.mock('src/common/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class {},
}));
jest.mock('src/modules/user-service/user/user.schema', () => ({}));

describe('OrderController.checkout client IP', () => {
  const original = process.env.INTERNAL_PROXY_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.INTERNAL_PROXY_SECRET;
    else process.env.INTERNAL_PROXY_SECRET = original;
  });

  const ipFor = async (headers: Record<string, string>) => {
    const checkout = jest.fn().mockResolvedValue({});
    const controller = new OrderController({
      checkout,
    } as unknown as OrderService);
    await controller.checkout(
      { _id: 'u1' } as unknown as UserDocument,
      {} as CheckoutDto,
      { ip: '10.0.0.1', headers } as unknown as Request,
    );
    const [[, , meta]] = checkout.mock.calls as [
      [string, CheckoutDto, { ip?: string }],
    ];
    return meta.ip;
  };

  const forwarded = {
    'x-client-ip': '1.2.3.4',
    'x-internal-proxy-key': 'shh',
  };

  it('uses the IP forwarded by the trusted storefront', async () => {
    process.env.INTERNAL_PROXY_SECRET = 'shh';
    await expect(ipFor(forwarded)).resolves.toBe('1.2.3.4');
  });

  it('uses req.ip for a caller without the key', async () => {
    process.env.INTERNAL_PROXY_SECRET = 'shh';
    await expect(ipFor({ 'x-client-ip': '1.2.3.4' })).resolves.toBe('10.0.0.1');
  });

  it('passes no IP when no secret is set, so a shared IP is not capped', async () => {
    delete process.env.INTERNAL_PROXY_SECRET;
    await expect(ipFor(forwarded)).resolves.toBeUndefined();
  });
});
