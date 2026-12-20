import {
  BadRequestException,
  ExecutionContext,
  ServiceUnavailableException,
} from '@nestjs/common';
import { config } from 'src/config';
import { TurnstileGuard } from './turnstile.guard';

const ctx = (headers: Record<string, string> = {}) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ headers, ip: '1.2.3.4' }) }),
  }) as unknown as ExecutionContext;

describe('TurnstileGuard', () => {
  const guard = new TurnstileGuard();
  const original = config.turnstileSecret;
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    config.turnstileSecret = original;
  });

  it('lets everything through when no secret is configured', async () => {
    config.turnstileSecret = '';
    await expect(guard.canActivate(ctx())).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a request without a token', async () => {
    config.turnstileSecret = 'secret';
    await expect(guard.canActivate(ctx())).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('accepts a token Cloudflare approves', async () => {
    config.turnstileSecret = 'secret';
    fetchMock.mockResolvedValue({
      json: () => Promise.resolve({ success: true }),
    });
    await expect(
      guard.canActivate(ctx({ 'x-turnstile-token': 'tok' })),
    ).resolves.toBe(true);
  });

  it('rejects a token Cloudflare refuses', async () => {
    config.turnstileSecret = 'secret';
    fetchMock.mockResolvedValue({
      json: () => Promise.resolve({ success: false }),
    });
    await expect(
      guard.canActivate(ctx({ 'x-turnstile-token': 'tok' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fails closed when Cloudflare is unreachable', async () => {
    config.turnstileSecret = 'secret';
    fetchMock.mockRejectedValue(new Error('network'));
    await expect(
      guard.canActivate(ctx({ 'x-turnstile-token': 'tok' })),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
