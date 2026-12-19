import { toAsciiDigits } from 'src/utils/helpers/phone';

export { normalizePhone, isValidBdMobile } from 'src/utils/helpers/phone';

const ABBREVIATIONS: Record<string, string> = {
  rd: 'road',
  st: 'street',
  ave: 'avenue',
  apt: 'apartment',
};

/**
 * Address key from (street, city, postalCode). Used for BOTH blocklist entries
 * and checkout lookups so they always match. NFKC (folds full-width letters), lowercase, any digit script
 * to ASCII, punctuation collapsed (Bangla vowel signs kept), common
 * abbreviations expanded.
 */
export function normalizeAddress(parts: {
  street?: string | null;
  city?: string | null;
  postalCode?: string | null;
}): string {
  return toAsciiDigits(
    [parts.street, parts.city, parts.postalCode]
      .filter((p) => p !== undefined && p !== null && String(p).trim() !== '')
      .map((p) => String(p))
      .join(' ')
      .normalize('NFKC'),
  )
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .map((t) => ABBREVIATIONS[t] ?? t)
    .join(' ')
    .trim();
}
