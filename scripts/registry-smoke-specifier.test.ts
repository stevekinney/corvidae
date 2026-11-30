import { expect, test } from 'bun:test';
import { selectRegistrySmokeSpecifier } from './registry-smoke-specifier.ts';

test('imports the package root when it exports ".", and when exports is a sugar string', () => {
  expect(
    selectRegistrySmokeSpecifier('@lostgradient/storage', { '.': './a.js', './sql': './b.js' }),
  ).toBe('@lostgradient/storage');
  expect(selectRegistrySmokeSpecifier('@lostgradient/markdown', './index.js')).toBe(
    '@lostgradient/markdown',
  );
});

test('falls back to the first exported subpath when there is no root entry', () => {
  expect(
    selectRegistrySmokeSpecifier('@lostgradient/credentials', {
      './oidc': './oidc.js',
      './store': './store.js',
      './package.json': './package.json',
    }),
  ).toBe('@lostgradient/credentials/oidc');
});

test('skips wildcard and metadata subpaths, and fails when nothing is importable', () => {
  expect(
    selectRegistrySmokeSpecifier('@lostgradient/x', {
      './package.json': './package.json',
      './*': './*.js',
      './feature': './feature.js',
    }),
  ).toBe('@lostgradient/x/feature');
  expect(() =>
    selectRegistrySmokeSpecifier('@lostgradient/x', { './package.json': 'p' }),
  ).toThrow();
});

test('the registry smoke step in the release workflow selects its specifier with the script', async () => {
  const workflow = await Bun.file(
    new URL('../.github/workflows/cinder-npm-release.yml', import.meta.url),
  ).text();
  expect(workflow).toContain('scripts/registry-smoke-specifier.ts');
  expect(workflow).not.toContain("node --input-type=module -e 'await import(process.env.NPM_NAME)");
});
