import { resolveClientIp } from './client-ip-throttler.guard';

describe('resolveClientIp', () => {
  const base = { ip: '10.0.0.1' };

  afterEach(() => {
    delete process.env.INTERNAL_PROXY_SECRET;
  });

  it('uses req.ip without a secret configured', () => {
    expect(
      resolveClientIp({ ...base, headers: { 'x-client-ip': '1.2.3.4' } }),
    ).toBe('10.0.0.1');
  });

  it('trusts x-client-ip when the key matches', () => {
    process.env.INTERNAL_PROXY_SECRET = 'shh-secret';
    expect(
      resolveClientIp({
        ...base,
        headers: {
          'x-client-ip': '1.2.3.4',
          'x-internal-proxy-key': 'shh-secret',
        },
      }),
    ).toBe('1.2.3.4');
  });

  it('ignores x-client-ip when the key is wrong or missing', () => {
    process.env.INTERNAL_PROXY_SECRET = 'shh-secret';
    expect(
      resolveClientIp({
        ...base,
        headers: { 'x-client-ip': '1.2.3.4', 'x-internal-proxy-key': 'nope' },
      }),
    ).toBe('10.0.0.1');
    expect(
      resolveClientIp({ ...base, headers: { 'x-client-ip': '1.2.3.4' } }),
    ).toBe('10.0.0.1');
  });
});
