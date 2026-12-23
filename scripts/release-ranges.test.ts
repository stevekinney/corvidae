import { expect, test } from 'bun:test';
import {
  oldestAcceptedInstalls,
  openReleaseRange,
  publishedInternalDependency,
} from './release-ranges.ts';

test('a verifier installs the oldest of each package of ours that nothing else pins', () => {
  const manifest = {
    dependencies: {
      '@lostgradient/storage': '>=0.1.0 <1.0.0',
      '@lostgradient/storage-d1': '>=0.3.0 <1.0.0',
      armorer: '>=3.1.0 <4.0.0',
      zod: '>=4.0.0',
    },
    peerDependencies: {
      '@lostgradient/storage-postgres': '>=0.1.0 <1.0.0',
      '@lostgradient/backchannel': '0.5.0',
    },
    peerDependenciesMeta: { '@lostgradient/storage-postgres': { optional: true } },
  };
  expect(oldestAcceptedInstalls(manifest, ['/out/lostgradient-storage-d1-0.3.0.tgz'])).toEqual([
    '@lostgradient/storage@0.1.0',
    'armorer@3.1.0',
  ]);
});

test.each([
  ['0.36.0', '0.35.3', false],
  ['0.36.0', '0.36.0', true],
  ['0.36.0', '0.40.2', true],
  ['0.36.0', '1.0.0', false],
  ['0.38.0-next.0', '0.38.0-next.0', true],
  ['0.38.0-next.0', '0.38.0', true],
  ['3.1.0', '3.4.0', true],
  ['3.1.0', '4.0.0', false],
])('a package built against %s, installed beside %s, shares it: %p', (built, beside, shared) => {
  expect(Bun.semver.satisfies(beside, openReleaseRange(built))).toBe(shared);
});

test('a dependency outside the family accepts later minors', () => {
  const { range, peer } = publishedInternalDependency({
    packageName: '@lostgradient/bungalow',
    version: '0.4.0',
    dependency: '@lostgradient/hoard',
    dependencyVersion: '0.1.1',
  });
  expect(Bun.semver.satisfies('0.3.0', range)).toBe(true);
  expect(peer).toBe(false);
});

test.each([
  ['@lostgradient/backchannel-mcp', '@lostgradient/backchannel'],
  ['@lostgradient/operative-openrouter', '@lostgradient/operative-openai'],
])('%s takes exactly its own version of %s, as a peer', (packageName, dependency) => {
  const release = { packageName, dependency, version: '0.20.0' };
  expect(publishedInternalDependency({ ...release, dependencyVersion: '0.20.0' })).toEqual({
    range: '0.20.0',
    peer: true,
  });
  expect(() => publishedInternalDependency({ ...release, dependencyVersion: '0.19.0' })).toThrow(
    'lockstep',
  );
});

test('a companion names a package outside its family with a range', () => {
  const { peer } = publishedInternalDependency({
    packageName: '@lostgradient/operative-openai',
    version: '0.20.0',
    dependency: 'armorer',
    dependencyVersion: '3.1.0',
  });
  expect(peer).toBe(false);
});
