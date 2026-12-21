import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { config } from 'src/config';
import { resolveClientIp } from './client-ip-throttler.guard';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_HEADER = 'x-turnstile-token';

/**
 * Cloudflare Turnstile bot check. The storefront sends the widget token in the
 * `x-turnstile-token` header. With no TURNSTILE_SECRET_KEY configured the guard
 * lets everything through (local development), so enabling it is a config change.
 * It fails closed: if Cloudflare cannot be reached the request is refused.
 */
@Injectable()
export class TurnstileGuard implements CanActivate {
  private readonly logger = new Logger(TurnstileGuard.name);

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const secret = config.turnstileSecret;
    if (!secret) return true;

    const req = context.switchToHttp().getRequest<Record<string, any>>();
    const token = req.headers?.[TURNSTILE_HEADER];
    if (typeof token !== 'string' || !token || token.length > 2048) {
      throw new BadRequestException(
        'Please complete the security check and try again.',
      );
    }

    let ok = false;
    try {
      const res = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret,
          response: token,
          remoteip: resolveClientIp(req),
        }),
        signal: AbortSignal.timeout(5000),
      });
      const body = (await res.json()) as { success?: boolean };
      ok = body.success === true;
    } catch (err) {
      this.logger.error(`Turnstile verification unavailable: ${String(err)}`);
      throw new ServiceUnavailableException(
        'Security check is temporarily unavailable. Please try again.',
      );
    }

    if (!ok) {
      throw new BadRequestException(
        'Security check failed. Please refresh and try again.',
      );
    }
    return true;
  }
}
