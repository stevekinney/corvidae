import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { ROUTE_STYLES_FILTER } from './example-loader-plugin.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';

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
