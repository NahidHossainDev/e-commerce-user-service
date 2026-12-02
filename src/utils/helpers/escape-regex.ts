/** Escape user input so it can be embedded literally in a `$regex`. */
export const escapeRegex = (value: string): string =>
  // String(): a repeated query param arrives as an array.
  String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
