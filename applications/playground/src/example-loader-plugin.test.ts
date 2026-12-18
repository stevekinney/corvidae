import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { routeStylesPlugin } from './example-loader-plugin.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';

/** The path filter the plugin registers for its stub, read by running its `setup` against a recorder. */
function registeredFilter(): RegExp {
  const filters: RegExp[] = [];
  const recorder = {
    onLoad(constraints: { filter: RegExp }) {
      filters.push(constraints.filter);
    },
  };
  // eslint-disable-next-line no-unsafe-type-assertion -- the plugin calls only `onLoad`.
  void routeStylesPlugin.setup(recorder as unknown as Bun.PluginBuilder);
  expect(filters).toHaveLength(1);
  return filters[0]!;
}

const ROUTE_STYLES_FILTER = registeredFilter();

describe('routeStylesPlugin filter', () => {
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
