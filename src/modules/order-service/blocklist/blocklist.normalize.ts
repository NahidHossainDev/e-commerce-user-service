/** Normalisation helpers for blocklist keys. Pure functions. */

/**
 * Digits-only phone key. Bangladesh mobile formats (+8801712345678,
 * 8801712345678, 01712345678, 1712345678) all become 01712345678.
 * Anything that cannot be normalised keeps its digits only.
 */
export function normalizePhone(input?: string | null): string {
  let digits = String(input ?? '').replace(/\D/g, '');
  if (digits.startsWith('00880')) digits = digits.slice(4);
  if (digits.startsWith('880') && digits.length === 13)
    digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('1')) digits = `0${digits}`;
  return digits;
}

/** Lowercase, punctuation/whitespace collapsed key of street + city (+ postal code). */
export function normalizeAddress(parts: {
  street?: string | null;
  city?: string | null;
  postalCode?: string | null;
}): string {
  return [parts.street, parts.city, parts.postalCode]
    .filter((p) => p !== undefined && p !== null && String(p).trim() !== '')
    .map((p) => String(p))
    .join(' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
