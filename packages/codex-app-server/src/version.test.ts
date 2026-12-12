import { describe, expect, test } from 'bun:test';

import { compareVersions, versionFromUserAgent } from './version.ts';

describe('versionFromUserAgent', () => {
  test('reads the release the real server reports', () => {
    expect(versionFromUserAgent('probe/0.174.0 (Mac OS 27.0.1; arm64) unknown (probe; 0)')).toBe(
      '0.174.0',
    );
  });

  test('reads a release with a prerelease suffix', () => {
    expect(versionFromUserAgent('client/0.175.0-alpha.3 (Linux 6.1; x86_64) terminal')).toBe(
      '0.175.0',
    );
  });

  test('is undefined when no release can be read', () => {
    expect(versionFromUserAgent('something unexpected')).toBeUndefined();
  });
});

describe('compareVersions', () => {
  test.each([
    ['0.173.9', '0.174.0', -1],
    ['0.174.0', '0.174.0', 0],
    ['0.174.1', '0.174.0', 1],
    ['0.200.0', '0.99.0', 1],
  ] as const)('%s against %s', (left, right, sign) => {
    expect(Math.sign(compareVersions(left, right))).toBe(sign);
  });
});
