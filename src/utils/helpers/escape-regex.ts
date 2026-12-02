/** Escape user input so it can be embedded literally in a `$regex`. */
export const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
