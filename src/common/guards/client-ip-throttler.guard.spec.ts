import { resolveClientIp } from './client-ip-throttler.guard';

describe('resolveClientIp', () => {
  const base = { ip: '10.0.0.1' };

  const original = process.env.INTERNAL_PROXY_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.INTERNAL_PROXY_SECRET;
    else process.env.INTERNAL_PROXY_SECRET = original;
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

  it('does not throw and ignores a key of a different length', () => {
    process.env.INTERNAL_PROXY_SECRET = 'shh-secret';
    expect(
      resolveClientIp({
        ...base,
        headers: {
          'x-client-ip': '1.2.3.4',
          'x-internal-proxy-key': 'shh-secret-but-longer',
        },
      }),
    ).toBe('10.0.0.1');
  });

  it('trims whitespace in the forwarded IP and rejects blank/oversized ones', () => {
    process.env.INTERNAL_PROXY_SECRET = 'shh-secret';
    const headers = (ip: string) => ({
      'x-client-ip': ip,
      'x-internal-proxy-key': 'shh-secret',
    });
    expect(resolveClientIp({ ...base, headers: headers('  1.2.3.4 ') })).toBe(
      '1.2.3.4',
    );
    expect(resolveClientIp({ ...base, headers: headers('   ') })).toBe(
      '10.0.0.1',
    );
    expect(resolveClientIp({ ...base, headers: headers('1'.repeat(65)) })).toBe(
      '10.0.0.1',
    );
  });
});
