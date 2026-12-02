import { expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import { WORKERD_COMPATIBILITY_DATE } from './workerd.ts';
import { readWranglerOptions } from './wrangler.ts';

const fixture = (name: string): string =>
  new URL(`./fixtures/wrangler/${name}`, import.meta.url).pathname;

test('reads a JSONC file with comments and trailing commas', async () => {
  const options = await readWranglerOptions(fixture('full.jsonc'), WORKERD_COMPATIBILITY_DATE);
  expect(options.d1Databases).toEqual(['DB']);
});

test('the path must be absolute', async () => {
  const failure = await rejectionOf(
    readWranglerOptions('wrangler.jsonc', WORKERD_COMPATIBILITY_DATE),
  );
  expect((failure as Error).message).toContain('absolute');
});

test('the file must be wrangler.jsonc or wrangler.json, never TOML', async () => {
  const failure = await rejectionOf(
    readWranglerOptions('/somewhere/wrangler.toml', WORKERD_COMPATIBILITY_DATE),
  );
  expect((failure as Error).message).toContain('TOML');
});

test('a file that is missing fails and names the path', async () => {
  const failure = await rejectionOf(
    readWranglerOptions(fixture('missing.jsonc'), WORKERD_COMPATIBILITY_DATE),
  );
  expect((failure as Error).message).toContain('missing.jsonc');
});
