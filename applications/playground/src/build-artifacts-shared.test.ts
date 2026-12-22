import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildInputPaths, buildInputsAffected } from './build-artifacts-shared.ts';

test('matches actual inputs and conservatively invalidates a missing path', () => {
  const own = import.meta.path;
  const unrelated = join(import.meta.dir, 'playground-paths.ts');
  const inputs = buildInputPaths({
    inputs: { [own]: { imports: [] } },
    outputs: {},
  } as unknown as Bun.BuildMetafile);
  expect(buildInputsAffected(inputs, new Set([own]))).toBe(true);
  expect(buildInputsAffected(inputs, new Set([unrelated]))).toBe(false);
  expect(
    buildInputsAffected(inputs, new Set([join(import.meta.dir, 'missing-example.svelte')])),
  ).toBe(true);
});
