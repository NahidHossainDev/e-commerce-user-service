import { generateBaseId } from 'src/utils/helpers/generateBaseId';

export function generateTransactionId(): string {
  return `TNX-${generateBaseId()}`;
}

/**
 * Wallet transaction id: `<prefix>-<full uuidv7 hex>`. The whole UUID is kept;
 * taking only its first group (timestamp bits) collided within ~65 s.
 */
export function generateWalletTransactionId(prefix = 'WLT'): string {
  return `${prefix}-${generateBaseId().replace(/-/g, '').toUpperCase()}`;
}
