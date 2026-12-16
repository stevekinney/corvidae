import { plugin } from 'bun';
import { beforeAll, expect, mock, test } from 'bun:test';

import { sveltePlugin } from '../svelte-plugin.ts';
import { setupHappyDom } from './happy-dom.ts';

// This package's tests run without the `browser` export condition, so a bare `svelte` import
// resolves to the server entry, where `hydrate` throws. Point it at the client entry for this file.
// A compiled client component also imports `svelte/internal/init-operations`,
// which without the condition resolves to a no-op server module and leaves `hydrate` without the
// DOM operations it needs, so point that at its client module too.
const sveltePackageUrl = import.meta.resolve('svelte/package.json');
const svelteClientEntry = new URL('./src/index-client.js', sveltePackageUrl).href;
const svelteInitOperations = new URL('./src/internal/init-operations.js', sveltePackageUrl).href;
mock.module('svelte', () => import(svelteClientEntry));
mock.module('svelte/internal/init-operations', () => import(svelteInitOperations));
const { hydrateServerHtml } = await import('./svelte-hydration.ts');

// Literal server markup for `fixtures/svelte-plugin-component.svelte` with `name: 'Corvidae'`, so
// hydration is exercised here without spawning a server process.
const serverHtml = '<!--[--><p>Hello Corvidae</p><!--]-->';

beforeAll(async () => {
  await plugin(sveltePlugin({ generate: 'client' }));
});

test('hydrates supplied server HTML without warnings and reports it', async () => {
  // `init-operations` reads `window` when the component first imports it.
  setupHappyDom();
  const { default: Component } = await import('../fixtures/svelte-plugin-component.svelte');
  const result = hydrateServerHtml(Component, serverHtml, { name: 'Corvidae' });

  try {
    expect(result.ssrHtml).toBe(serverHtml);
    expect(result.container.parentElement).toBe(document.body);
    expect(result.container.querySelector('p')?.textContent).toBe('Hello Corvidae');
    expect(result.warnings).toEqual([]);
  } finally {
    await result.cleanup();
  }
  expect(result.container.isConnected).toBe(false);
});
