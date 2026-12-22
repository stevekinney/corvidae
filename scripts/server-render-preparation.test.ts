import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testFiles, unpreparedServerRenders } from './server-render-preparation-support.ts';

describe('server render preparation', () => {
  test('does not traverse generated directories while discovering source tests', () => {
    const directory = mkdtempSync(join(tmpdir(), 'server-render-discovery-'));
    const workspace = join(directory, 'packages', 'example');
    const coverage = join(workspace, 'coverage');
    const sourceTest = join(workspace, 'src', 'example.test.ts');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    mkdirSync(coverage);
    writeFileSync(sourceTest, '');
    // A forbidden traversal fails deterministically, without racing coverage cleanup.
    chmodSync(coverage, 0);
    try {
      expect(testFiles(directory)).toEqual([sourceTest]);
    } finally {
      chmodSync(coverage, 0o700);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('flags a render inside a test body that has no module-scope prepare', () => {
    const source = [
      "const sourcePath = new URL('./a.svelte', import.meta.url).pathname;",
      "test('ssr', async () => {",
      '  await renderSvelteOnServer(sourcePath);',
      '  await renderThenHydrate(Component, sourcePath, {});',
      "  await renderSvelteOnServer(new URL('./b.svelte', import.meta.url).pathname);",
      '});',
    ].join('\n');
    expect(unpreparedServerRenders(source)).toEqual([
      'line 3: renderSvelteOnServer(sourcePath) has no module-scope prepare',
      'line 4: renderThenHydrate(sourcePath) has no module-scope prepare',
      'line 5: renderSvelteOnServer source must be a module-scope constant',
    ]);
  });

  test('accepts prepared sources and module-scope renders', () => {
    const source = [
      "const sourcePath = new URL('./a.svelte', import.meta.url).pathname;",
      'await prepareSvelteServerSource(sourcePath);',
      'const html = await renderSvelteOnServer(otherPath);',
      "test('ssr', async () => {",
      '  await renderThenHydrate(\n    Component,\n    sourcePath,\n    {},\n  );',
      '});',
    ].join('\n');
    expect(unpreparedServerRenders(source)).toEqual([]);
  });

  test('requires the build-flag prepare for the build-flag check', () => {
    const source = [
      'await prepareSvelteServerSource(sourcePath);',
      "test('ssr', async () => {",
      '  await checkBuildFlagHydrationSafety(sourcePath);',
      '});',
    ].join('\n');
    expect(unpreparedServerRenders(source)).toEqual([
      'line 3: checkBuildFlagHydrationSafety(sourcePath) has no module-scope prepare',
    ]);
  });

  test('matches plural preparations to the identifiers explicitly in their source array', () => {
    const source = [
      'await prepareSvelteServerSources([first,\n second, first]);',
      'await prepareSvelteServerSources(otherSources);',
      "test('ssr', async () => {",
      '  await renderSvelteOnServer(first);',
      '  await importSvelteOnServer(second);',
      '  await renderSvelteOnServer(third);',
      '  await checkBuildFlagHydrationSafety(first);',
      '});',
    ].join('\n');
    expect(unpreparedServerRenders(source)).toEqual([
      'line 7: renderSvelteOnServer(third) has no module-scope prepare',
      'line 8: checkBuildFlagHydrationSafety(first) has no module-scope prepare',
    ]);
  });
});
