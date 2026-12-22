import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Whether the token a caller sent is the configured one. Both are hashed first so the comparison takes the same time
 * whatever their lengths, and so a wrong guess learns nothing from how long the answer took.
 */
export function bootstrapTokenMatches(given: string | undefined, expected: string): boolean {
  if (given === undefined) return false;
  return timingSafeEqual(digest(given), digest(expected));
}
