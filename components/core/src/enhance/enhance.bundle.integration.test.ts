/// <reference lib="dom" />
/**
 * The bundle of `@lostgradient/cinder/enhance` (COR-3482): it holds no Svelte, and each behavior is
 * a chunk the page fetches only when it has something for it. The bundle is built once, and each
 * page imports a copy of it whose behavior chunks report that they ran.
 */
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { quietFor, setupHappyDom, waitUntil } from '@lostgradient/testing';

setupHappyDom();

const behaviors = ['code-copy', 'code-image', 'table-copy'];
const root = await mkdtemp(join(tmpdir(), 'cinder-enhance-bundle-'));
afterAll(() => rm(root, { recursive: true, force: true }));

const built = await Bun.build({
  entrypoints: [join(import.meta.dir, 'index.ts')],
  outdir: join(root, 'dist'),
  target: 'browser',
  splitting: true,
  minify: true,
  metafile: true,
  naming: { entry: '[name].js', chunk: '[name]-[hash].js' },
});
if (!built.success) throw new AggregateError(built.logs, 'The bundle did not build.');
const { inputs, outputs } = built.metafile!;

/** The chunk a behavior's module was built into. */
const chunkOf = (behavior: string): string => {
  const found = Object.entries(outputs).find(([, output]) =>
    output.entryPoint?.endsWith(`/enhance/${behavior}.ts`),
  );
  if (!found) throw new Error(`No chunk for ${behavior}.`);
  return basename(found[0]);
};

/**
 * Imports a fresh copy of the bundle, enhances `markup`, waits for `controls` controls and then for
 * anything else still arriving, and says which behaviors ran.
 */
async function behaviorsLoadedFor(
  name: string,
  markup: string,
  controls: number,
): Promise<string[]> {
  const directory = join(root, name);
  await cp(join(root, 'dist'), directory, { recursive: true });
  const loaded: string[] = [];
  Object.defineProperty(globalThis, `loaded-${name}`, { configurable: true, value: loaded });
  for (const behavior of behaviors) {
    const file = Bun.file(join(directory, chunkOf(behavior)));
    await Bun.write(
      file,
      `globalThis[${JSON.stringify(`loaded-${name}`)}].push(${JSON.stringify(behavior)});\n${await file.text()}`,
    );
  }
  const { enhance } = (await import(join(directory, 'index.js'))) as typeof import('./index.ts');
  const page = document.createElement('main');
  page.innerHTML = markup;
  const cleanup = enhance(page);
  await waitUntil(() => page.querySelectorAll('button[data-cinder-enhance]').length === controls);
  // A behavior that should not load would be on its way by now.
  await quietFor(100);
  cleanup();
  return loaded.toSorted();
}

const codeBlock =
  '<div class="cinder-code-block" data-cinder-copy=""><div class="cinder-code-block__meta"><span class="cinder-code-block__copy-slot"></span></div></div>';
const table = '<table class="cinder-table"><tbody><tr><td>a</td></tr></tbody></table>';

describe('the enhance bundle', () => {
  test('holds no Svelte module', () => {
    const svelte = Object.keys(inputs).filter(
      (path) => path.endsWith('.svelte') || /node_modules\/svelte\//.test(path),
    );
    expect(Object.keys(inputs).some((path) => path.endsWith('/enhance/index.ts'))).toBe(true);
    expect(svelte).toEqual([]);
  });

  test('loads each behavior only for a page that has a match for it', async () => {
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: class {} });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: async () => {} },
    });

    expect(await behaviorsLoadedFor('nothing', '<p>Prose</p>', 0)).toEqual([]);
    expect(await behaviorsLoadedFor('table', table, 1)).toEqual(['table-copy']);
    expect(
      await behaviorsLoadedFor('hidden', `<div class="cinder-sr-only">${table}</div>`, 0),
    ).toEqual([]);
    expect(await behaviorsLoadedFor('code', codeBlock, 2)).toEqual(['code-copy', 'code-image']);
  });
});
