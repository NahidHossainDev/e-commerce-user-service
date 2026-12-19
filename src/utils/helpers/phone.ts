import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * Maps every Unicode decimal digit (\p{Nd}: Arabic-Indic, Bengali, full-width…)
 * to ASCII 0-9. Decimal digit runs in Unicode start at a zero, so a digit's
 * value is its offset within its contiguous run, modulo 10.
 */
export function toAsciiDigits(input: string): string {
  const isNd = (cp: number) => /^\p{Nd}$/u.test(String.fromCodePoint(cp));
  return Array.from(input)
    .map((ch) => {
      const cp = ch.codePointAt(0)!;
      if (!isNd(cp)) return ch;
      let offset = 0;
      while (cp - offset - 1 >= 0 && isNd(cp - offset - 1)) offset++;
      return String(offset % 10);
    })
    .join('');
}

/** Canonical Bangladesh mobile key: 01XXXXXXXXX. Unparseable input keeps digits only. */
export function normalizePhone(input?: string | null): string {
  let raw = toAsciiDigits(String(input ?? '').normalize('NFKC'));
  // Drop extensions / trailing junk: cut at the first char that cannot be part
  // of a number (letters, ';', '#', ',', '*').
  const cut = raw.search(/[^\d\s+\-().]/);
  if (cut >= 0) raw = raw.slice(0, cut);

  const parsed = parsePhoneNumberFromString(raw, 'BD');
  if (
    parsed &&
    parsed.country === 'BD' &&
    /^1\d{9}$/.test(parsed.nationalNumber)
  ) {
    return `0${parsed.nationalNumber}`;
  }

  // Fallback for inputs libphonenumber rejects (e.g. +88001712345678).
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00880')) digits = digits.slice(5);
  else if (digits.startsWith('880') && digits.length > 11)
    digits = digits.slice(3);
  if (digits.length === 10 && digits.startsWith('1')) digits = `0${digits}`;
  return digits;
}

export const isValidBdMobile = (normalized: string): boolean =>
  /^01[3-9]\d{8}$/.test(normalized);
