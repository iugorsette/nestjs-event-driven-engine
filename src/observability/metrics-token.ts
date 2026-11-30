import { createHash, timingSafeEqual } from 'node:crypto';

export function digestMetricsToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function matchesMetricsToken(
  header: unknown,
  expectedDigest: Buffer,
): boolean {
  const match =
    typeof header === 'string'
      ? /^Bearer ([\x21-\x7E]{32,256})$/.exec(header)
      : null;
  return timingSafeEqual(expectedDigest, digestMetricsToken(match?.[1] ?? ''));
}
