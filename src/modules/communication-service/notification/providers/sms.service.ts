import { Injectable, Logger } from '@nestjs/common';
import { config } from 'src/config';

/**
 * Sends transactional SMS. Only the console provider exists today (it logs the
 * message). A real Bangladesh gateway plugs in here behind SMS_PROVIDER.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  /** Returns true when the message was handed to a provider. Never throws. */
  send(to: string | undefined | null, text: string): Promise<boolean> {
    if (!to) return Promise.resolve(false);
    if (config.sms.provider === 'console') {
      this.logger.log(`[SMS console] to ${to}: ${text}`);
      return Promise.resolve(true);
    }
    this.logger.debug(`No SMS provider configured; SMS to ${to} not sent`);
    return Promise.resolve(false);
  }
}
