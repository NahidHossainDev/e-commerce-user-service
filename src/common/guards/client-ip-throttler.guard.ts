import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { timingSafeEqual } from 'crypto';

/**
 * ThrottlerGuard that limits per real client, not per proxy.
 *
 * The storefront runs server-side route handlers, so the backend only sees the
 * storefront host's IP. The storefront forwards the visitor IP in `x-client-ip`
 * together with `x-internal-proxy-key`. We trust that header ONLY when the key
 * matches INTERNAL_PROXY_SECRET (constant-time compare); otherwise we fall
 * back to `req.ip` (the last X-Forwarded-For hop, via `trust proxy` = 1 in main.ts), so the header cannot be spoofed.
 */
@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    return Promise.resolve(resolveClientIp(req));
  }
}

export function resolveClientIp(req: Record<string, any>): string {
  const secret = process.env.INTERNAL_PROXY_SECRET;
  const key = req.headers?.['x-internal-proxy-key'];
  const forwarded = req.headers?.['x-client-ip'];

  if (secret && typeof key === 'string' && typeof forwarded === 'string') {
    const a = Buffer.from(key);
    const b = Buffer.from(secret);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      const ip = forwarded.trim();
      if (ip && ip.length <= 64) return ip;
    }
  }
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

/**
 * Client IP for per-IP business caps (e.g. daily orders). Returns undefined when
 * INTERNAL_PROXY_SECRET is unset: req.ip is then the storefront server's, shared
 * by every customer, so capping on it would block everyone.
 */
export function resolveCapIp(req: Record<string, any>): string | undefined {
  if (!process.env.INTERNAL_PROXY_SECRET) return undefined;
  const ip = resolveClientIp(req);
  return ip === 'unknown' ? undefined : ip;
}
