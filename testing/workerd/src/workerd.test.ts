import { expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import {
  WORKERD_COMPATIBILITY_DATE,
  bundleAuxiliaryWorkers,
  resolveWranglerOptions,
  startWorker,
  withWorker,
  type WorkerOptions,
} from './workerd.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const entry = new URL('./fixture-worker.ts', import.meta.url).pathname;

test('uses an ISO compatibility date', () => {
  expect(WORKERD_COMPATIBILITY_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('an option passed directly replaces the same option of the wrangler file', async () => {
  const resolved = await resolveWranglerOptions<Partial<WorkerOptions>>({
    wrangler: fixture('wrangler/full.jsonc'),
    bindings: { OWN: 'explicit' },
  });
  expect(resolved.bindings).toEqual({ OWN: 'explicit' });
  // An option not passed keeps the file's value.
  expect(resolved.d1Databases).toEqual(['DB']);
  expect(resolved.kvNamespaces).toEqual(['KV']);
  expect('wrangler' in resolved).toBe(false);
});

test('options without a wrangler file are returned as they are', async () => {
  const given: Partial<WorkerOptions> = { bindings: { OWN: 'explicit' } };
  expect(await resolveWranglerOptions(given)).toEqual({ bindings: { OWN: 'explicit' } });
});

test('withWorker fails on a wrangler key it does not support, naming the key', async () => {
  const failure = await rejectionOf(
    withWorker({ entry, wrangler: fixture('wrangler/unknown-key.jsonc') }, async () => undefined),
  );
  expect((failure as Error).message).toContain('triggers');
});

test('an auxiliary Worker named __proto__ is bundled under that name', async () => {
  const workers = Object.fromEntries([
    ['__proto__', { entry: fixture('auxiliary-worker.ts') }],
    ['constructor', { entry: fixture('auxiliary-worker.ts') }],
  ]);
  const scripts = await bundleAuxiliaryWorkers(workers);
  expect(Object.keys(scripts).toSorted()).toEqual(['__proto__', 'constructor']);
  expect(Object.getOwnPropertyDescriptor(scripts, '__proto__')?.value).toContain('from-auxiliary');
});

test('a wrangler file whose date equals the compatibilityDate option resolves', async () => {
  const resolved = await resolveWranglerOptions<Partial<WorkerOptions>>({
    wrangler: fixture('wrangler/other-date.jsonc'),
    compatibilityDate: '2025-01-01',
  });
  expect(resolved.compatibilityDate).toBe('2025-01-01');
});

test('startWorker fails on a compatibility date other than the shared one, naming both', async () => {
  const failure = await rejectionOf(
    startWorker({ entry, wrangler: fixture('wrangler/other-date.jsonc') }),
  );
  expect((failure as Error).message).toContain('2025-01-01');
  expect((failure as Error).message).toContain(WORKERD_COMPATIBILITY_DATE);
});
