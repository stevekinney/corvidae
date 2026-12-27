/**
 * The Codex release whose protocol this package's checked-in types were generated from. Some of
 * the client's behavior relies on this release and CI has no real binary: when the pin moves,
 * repeat the recorded run on COR-3651.
 */
export const PINNED_CODEX_VERSION = '0.174.0';

/**
 * The server's `userAgent` reads `<client name>/<version> (<platform>) ...`, so the version is the
 * numeric triple that follows a slash and precedes the platform in parentheses.
 */
export function versionFromUserAgent(userAgent: string): string | undefined {
  return /\/(\d+\.\d+\.\d+)(?:[-+][^\s(]*)?\s*\(/.exec(userAgent)?.[1];
}

/** Negative when `left` is older than `right`, zero when equal, positive when newer. */
export function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
