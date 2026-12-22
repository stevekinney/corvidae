import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { createSveltePlugin } from '@lostgradient/velveteen/compiler';
import { expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createExampleUpdates } from './example-updates.ts';
import { PLAYGROUND_TEMP_ROOT, repositoryRelativePath } from './playground-paths.ts';

test('falls back before building when an example changes its import surface', async () => {
  const path = '/example.svelte';
  const original = `<script>import { Button } from 'library';</script><Button />`;
  const updates = createExampleUpdates({
    directory: '/unused',
    generationDirectory: '/unused',
    sources: new Map([[path, original]]),
    facades: { browser: new Map([[path, new Map()]]), server: new Map([[path, new Map()]]) },
  });
  expect(
    await updates.stage([
      { key: 'button/basic', path, source: original.replace('Button', 'Other') },
    ]),
  ).toBeUndefined();
  expect(updates.versions()).toEqual({});
  expect(updates.asset('/_assets/live-examples/invalid.js')).toBeUndefined();
  await updates.dispose();
});

test('falls back for authored namespace imports in the original or edited example', async () => {
  const path = '/example.svelte';
  const namespace = `<script>import * as Widget from './widget.svelte';</script><Widget.default />`;
  const named = `<script>import Widget from './widget.svelte';</script><Widget />`;
  const sources = new Map([[path, namespace]]);
  const updates = createExampleUpdates({
    directory: '/unused',
    generationDirectory: '/unused',
    sources,
    facades: { browser: new Map([[path, new Map()]]), server: new Map([[path, new Map()]]) },
  });
  expect(
    await updates.stage([
      {
        key: 'widget/basic',
        path,
        source: namespace.replace('<Widget.default />', '<Widget.default label="Changed" />'),
      },
    ]),
  ).toBeUndefined();
  sources.set(path, named);
  expect(await updates.stage([{ key: 'widget/basic', path, source: namespace }])).toBeUndefined();
  await updates.dispose();
});

test('publishes browser and SSR replacements and keeps the last good versions after failure', async () => {
  await mkdir(PLAYGROUND_TEMP_ROOT, { recursive: true });
  const root = await mkdtemp(join(PLAYGROUND_TEMP_ROOT, 'example-update-test-'));
  try {
    const sourcePath = join(root, 'example.svelte');
    const source = `<script module>export const title = 'Example'; export const description = 'Example description';</script><p>Before</p>`;
    await Bun.write(sourcePath, source);
    const facades = {
      browser: new Map<string, Map<string, string>>(),
      server: new Map<string, Map<string, string>>(),
    };
    const runtime = {
      browser: [
        'svelte/internal/init-operations',
        'svelte/internal/disclose-version',
        'svelte/internal/flags/legacy',
        'svelte/internal/client',
      ],
      server: ['svelte/internal/server'],
    };
    let rendererFile = '';
    for (const target of ['browser', 'server'] as const) {
      const entries = new Map<string, string>();
      for (const [index, specifier] of runtime[target].entries()) {
        const path = join(root, `${target}-facade-${index}.ts`);
        await Bun.write(path, `export * from ${JSON.stringify(specifier)};`);
        entries.set(specifier, path);
      }
      const renderer = join(root, 'renderer.ts');
      if (target === 'server') await Bun.write(renderer, `export { render } from 'svelte/server';`);
      const outputDirectory = join(root, target);
      const build = await Bun.build({
        entrypoints: [sourcePath, ...entries.values(), ...(target === 'server' ? [renderer] : [])],
        outdir: outputDirectory,
        splitting: true,
        target: target === 'browser' ? 'browser' : 'bun',
        conditions:
          target === 'browser'
            ? ['browser', 'svelte', 'development']
            : ['bun', 'svelte', 'development'],
        naming: { entry: 'entries/[name]-[hash].[ext]', chunk: 'chunks/[name]-[hash].[ext]' },
        env: 'disable',
        define: { 'process.env.NODE_ENV': '"development"' },
        metafile: true,
        plugins: [
          createSveltePlugin({
            target: target === 'browser' ? 'client' : 'server',
            development: true,
            css: 'injected',
            filename: repositoryRelativePath,
          }),
        ],
      });
      expect(build.success).toBe(true);
      const outputFor = (path: string) => {
        const entry = Object.entries(build.metafile!.outputs).find(
          ([, detail]) => detail.entryPoint && resolve(detail.entryPoint) === path,
        );
        if (!entry) throw new Error(`Missing fixture output for ${path}`);
        return entry[0].replace(/^\.\//, '');
      };
      facades[target].set(
        sourcePath,
        new Map([...entries].map(([specifier, path]) => [specifier, outputFor(path)])),
      );
      if (target === 'server') rendererFile = join(outputDirectory, outputFor(renderer));
    }
    const directory = join(root, 'updates');
    const updates = createExampleUpdates({
      directory,
      generationDirectory: root,
      sources: new Map([[sourcePath, source]]),
      facades,
    });
    try {
      const staged = await updates.stage([
        { key: 'example/basic', path: sourcePath, source: source.replace('Before', 'After') },
      ]);
      expect(staged).toBeDefined();
      await staged!.publish();
      const first = updates.versions()['example/basic']!;
      expect(await updates.asset(`/_assets/live-examples/${first}.js`)?.text()).toContain('After');
      const module = await import(pathToFileURL(join(directory, `${first}.js`)).href);
      const renderer = (await import(
        pathToFileURL(rendererFile).href
      )) as typeof import('svelte/server');
      expect(renderer.render(module.default).body).toContain('After');
      expect(
        await throwingRejectionOf(
          updates.stage([
            { key: 'example/basic', path: sourcePath, source: '<script>let =</script>' },
          ]),
        ),
      ).toThrow();
      expect(updates.versions()['example/basic']).toBe(first);
      expect(await updates.asset(`/_assets/live-examples/${first}.js`)?.text()).toContain('After');
      const filesBefore = await readdir(directory);
      filesBefore.sort();
      const write = spyOn(Bun, 'write').mockImplementation(async (destination) => {
        if (typeof destination !== 'string') throw new Error('Unexpected destination');
        await writeFile(destination, 'partial');
        throw new Error('Interrupted write');
      });
      try {
        expect(
          await throwingRejectionOf(
            updates.stage([
              { key: 'example/basic', path: sourcePath, source: source.replace('Before', 'Later') },
            ]),
          ),
        ).toThrow('Interrupted write');
      } finally {
        write.mockRestore();
      }
      const filesAfter = await readdir(directory);
      expect(filesAfter.toSorted()).toEqual(filesBefore);
      expect(updates.versions()['example/basic']).toBe(first);
    } finally {
      await updates.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
