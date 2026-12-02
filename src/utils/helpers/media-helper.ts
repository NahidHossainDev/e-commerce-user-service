import * as path from 'path';

/**
 * Extracts a media ID (UUID) from a media URL.
 * Assumes the ID is the filename without extension.
 * Example: https://pub-xxxx.r2.dev/tmp/images/550e8400-e29b-41d4-a716-446655440000.webp
 * Returns: 550e8400-e29b-41d4-a716-446655440000
 */
export function extractMediaIdFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const filename = url.split('/').pop();
    if (!filename) return null;
    return path.parse(filename).name;
  } catch {
    return null;
  }
}

const MEDIA_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Collects the media IDs of every uploaded-file URL found anywhere in `value`
 * (nested objects/arrays, e.g. CMS component data). Only URLs whose file name
 * is a media UUID count, so static paths like `/images/banner.jpg` are skipped.
 */
export function collectMediaIds(value: unknown, found = new Set<string>()) {
  if (typeof value === 'string') {
    if (value.includes('/')) {
      const id = extractMediaIdFromUrl(value);
      if (id && MEDIA_ID_PATTERN.test(id)) found.add(id);
    }
  } else if (Array.isArray(value)) {
    value.forEach((v) => collectMediaIds(v, found));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach((v) => collectMediaIds(v, found));
  }
  return found;
}
