import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { exampleLoaderPlugin, routeStylesPlugin } from './example-loader-plugin.ts';
import { generatedFilesPlugin } from './manifest-cache.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';
import { createSyntheticSources } from './synthetic-component-sources.test-support.ts';
import { shippedThemeValuesPlugin } from './theme-shipped-values-plugin.ts';

test('embeds the staged shipped token values for server rendering', async () => {
  const plugin = await shippedThemeValuesPlugin({
    light: { '--cinder-probe': 'candidate' },
    dark: {},
  });
  let load!: () => unknown;
  await plugin.setup({
    onLoad(_filter: unknown, callback: () => unknown) {
      load = callback;
    },
  } as unknown as Bun.PluginBuilder);
  expect(await load()).toMatchObject({ contents: expect.stringContaining('candidate') });
});

test('bundles candidate generated JSON without writing it to disk', async () => {
  const generated = join(REPOSITORY_ROOT, 'components/tokens/src/tokens/registry.generated.json');
  const entry = join(PLAYGROUND_ROOT, 'src/.token-overlay-test.ts');
  const result = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: `import value from ${JSON.stringify(generated)}; console.log(value);` },
    plugins: [generatedFilesPlugin(new Map([[generated, '{"probe":"candidate-token"}']]))],
    target: 'browser',
  });
  expect(result.success).toBe(true);
  expect(await result.outputs[0]!.text()).toContain('candidate-token');
});

test('builds a loader from the staged schema instead of stale prepared schema', async () => {
  const synthetic = await createSyntheticSources();
  try {
    const source = synthetic.cinder;
    const definition = {
      name: 'alpha',
      filePath: join(source.componentDirectory('alpha'), 'alpha.svelte'),
      importPath: source.importPath('alpha'),
      source,
    };
    const plugin = await exampleLoaderPlugin({
      definitions: [
        {
          ...definition,
          name: 'beta',
          filePath: join(source.componentDirectory('beta'), 'beta.svelte'),
          importPath: source.importPath('beta'),
        },
        definition,
      ],
      exportNames: new Map([
        ['alpha', 'Alpha'],
        ['beta', 'Beta'],
      ]),
      schemas: new Map([
        [
          'alpha',
          {
            properties: { variant: { type: 'string', enum: ['new-choice', 'another'] } },
            required: [],
          },
        ],
      ]),
    });
    const loads: Array<(args: { path: string }) => unknown> = [];
    await plugin.setup({
      onLoad(_filter: unknown, callback: (args: { path: string }) => unknown) {
        loads.push(callback);
      },
      onResolve() {},
    } as unknown as Bun.PluginBuilder);
    const result = await loads[0]!({ path: join(PLAYGROUND_ROOT, 'src/example-loaders.ts') });
    if (typeof result !== 'object' || result === null || !('contents' in result)) {
      throw new Error('Missing example loader module');
    }
    expect(result.contents).toContain('new-choice');
    expect(result.contents).toMatch(/label: "Alpha".*label: "Beta"/s);
  } finally {
    synthetic.dispose();
  }
});

/** The path filter the plugin registers for its stub, read by running its `setup` against a recorder. */
function registeredFilter(): RegExp {
  const filters: RegExp[] = [];
  const recorder = {
    onLoad(constraints: { filter: RegExp }) {
      filters.push(constraints.filter);
    },
    onResolve() {},
  };
  // eslint-disable-next-line no-unsafe-type-assertion -- the recorder provides both hooks the plugin registers.
  void routeStylesPlugin.setup(recorder as unknown as Bun.PluginBuilder);
  expect(filters).toHaveLength(1);
  return filters[0]!;
}

const ROUTE_STYLES_FILTER = registeredFilter();

describe('routeStylesPlugin filter', () => {
  test('keeps the theme builder stylesheet as a browser-loadable CSS import', async () => {
    const entry = join(PLAYGROUND_ROOT, 'src/.route-styles-test.ts');
    const css = join(PLAYGROUND_ROOT, 'src/.route-styles-test.css');
    const result = await Bun.build({
      entrypoints: [entry],
      files: {
        [entry]: `import ${JSON.stringify(css)};`,
        [css]: '@import url("/playground-styles/theme-builder.css");',
      },
      plugins: [routeStylesPlugin],
      target: 'browser',
    });
    expect(result.success).toBe(true);
    const stylesheet = result.outputs.find((output) => output.path.endsWith('.css'));
    expect(stylesheet).toBeDefined();
    expect(await stylesheet!.text()).toContain('/playground-styles/theme-builder.css');
  });

  // A stylesheet a component workspace keeps under its `src/` must reach the route's sidecars,
  // never the browser registry's initial payload. A family extracted from core is such a
  // workspace, and naming the packages by hand left each new one's CSS in every route's
  // first navigation (COR-2087: +245 KB decoded on every route).
  test('stubs every stylesheet any component workspace keeps under src', async () => {
    const unmatched: string[] = [];
    let checked = 0;
    for await (const file of new Bun.Glob('components/*/src/**/*.css').scan({
      cwd: REPOSITORY_ROOT,
      absolute: true,
    })) {
      if (file.includes('/node_modules/')) continue;
      checked += 1;
      if (!ROUTE_STYLES_FILTER.test(file)) unmatched.push(file);
    }
    expect(checked).toBeGreaterThan(0);
    expect(unmatched).toEqual([]);
  });

  test('leaves the playground and dependency stylesheets bundled', () => {
    expect(ROUTE_STYLES_FILTER.test(join(PLAYGROUND_ROOT, 'src', 'components', 'page.css'))).toBe(
      false,
    );
    expect(
      ROUTE_STYLES_FILTER.test(join(REPOSITORY_ROOT, 'node_modules', 'pkg', 'components', 'a.css')),
    ).toBe(false);
    expect(
      ROUTE_STYLES_FILTER.test(join(REPOSITORY_ROOT, 'components', 'core', 'scripts', 'a.css')),
    ).toBe(false);
  });
});
