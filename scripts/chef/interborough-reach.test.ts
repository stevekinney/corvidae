import { describe, expect, test } from 'bun:test';

import { treeRunner } from './interborough-reach.test-support.ts';
import { componentDirectory, unreachedComponentPaths } from './interborough-reach.ts';

const head = 'b'.repeat(40);
const core = 'components/core/src';
const chat = 'components/chat/src';

const base: Record<string, string> = {
  [`${core}/index.ts`]: `
    import './styles/index.css';
    export { default as Button } from './components/button/index.ts';
    export type { ButtonProps } from './components/button/index.ts';
    export { default as DataGrid, parseDelimitedText } from './components/data-grid/index.ts';
    export { default as Dropdown } from './components/dropdown/index.ts';
    export { default as Popover } from './components/popover/index.ts';
    export { default as Menu } from './components/menu/index.ts';
    export * as Everything from './components/everything/index.ts';
    export * from './components/wildcard/index.ts';
    export * from './exports/utilities.ts';
  `,
  [`${core}/components/button/button.svelte`]: 'Button',
  [`${core}/components/data-grid/data-grid.svelte`]: 'DataGrid parseDelimitedText',
  [`${core}/components/data-grid/data-grid.test.ts`]: 'DataGrid',
  [`${core}/components/data-grid/README.md`]: 'DataGrid',
  [`${core}/components/data-grid/_internal/column-model.svelte.ts`]: 'export {}',
  [`${core}/components/dropdown/dropdown.svelte`]:
    "import Popover from '../popover/popover.svelte'",
  [`${core}/components/popover/popover.svelte`]: '',
  [`${core}/components/menu/menu.svelte`]: "import Popover from '../popover/popover.svelte'",
  [`${core}/components/everything/everything.svelte`]: '',
  [`${core}/components/wildcard/wildcard.svelte`]: '',
  [`${core}/components/hidden/hidden.svelte`]: '',
  [`${core}/utilities/format.ts`]: 'export {}',
  [`${core}/panel/panel.svelte`]: '',
  [`${chat}/index.ts`]: "export * from './lib/components/chat/index.ts';",
  [`${chat}/lib/components/chat/chat.svelte`]: '',
  'components/terminal/src/lib/components/shell/shell.svelte': '',
  'applications/interborough/src/routes/home/home-page.svelte': 'Button',
  'applications/playground/src/routes/grid.svelte': 'DataGrid',
};

const path = (slug: string) => `${core}/components/${slug}/${slug}.svelte`;
const run = (
  paths: string[],
  files: Record<string, string> = {},
  options: { fail?: string; omit?: readonly string[] } = {},
) => {
  const tree = { ...base, ...files };
  for (const omitted of options.omit ?? []) delete tree[omitted];
  const answers = treeRunner(tree, options.fail);
  const unreached = [
    ...unreachedComponentPaths(paths, { runner: answers.runner, worktree: '.', head }),
  ];
  return { unreached, commands: answers.commands };
};

describe('componentDirectory', () => {
  test.each([
    [
      `${core}/components/data-grid/_internal/column-model.svelte.ts`,
      `${core}/components/data-grid`,
    ],
    [`${chat}/lib/components/chat/chat.svelte`, `${chat}/lib/components/chat`],
  ])('%s belongs to %s', (file, directory) => {
    expect(componentDirectory(file)).toBe(directory);
  });

  test.each([
    `${core}/utilities/format.ts`,
    `${core}/_internal/field-control.ts`,
    `${core}/index.ts`,
    `${core}/tokens/colors.ts`,
    'applications/interborough/src/application/views.ts',
  ])('%s is outside every component directory', (file) => {
    expect(componentDirectory(file)).toBeUndefined();
  });
});

describe('unreachedComponentPaths', () => {
  const grid = path('data-grid');

  test('a component nothing outside it references is unreached', () => {
    // Its own sources, tests and documentation, and an application other than Interborough, do not
    // reach it, and neither does the barrel that re-exports it.
    expect(run([grid]).unreached).toEqual([grid]);
    const internal = `${core}/components/data-grid/_internal/column-model.svelte.ts`;
    expect(run([internal]).unreached).toEqual([internal]);
  });

  test('a component Interborough names is reached', () => {
    expect(run([path('button')]).unreached).toEqual([]);
  });

  test.each([
    'applications/interborough/src/routes/orders/orders-page.svelte',
    'plugins/inspectors/src/orders.svelte',
    'packages/connected-apps/src/orders.ts',
    `${core}/panel/orders-panel.svelte`,
  ])('a source that names it, %s, reaches it', (source) => {
    expect(run([grid], { [source]: 'const grid = DataGrid;' }).unreached).toEqual([]);
    expect(run([grid], { [source]: 'import parseDelimitedText from "x";' }).unreached).toEqual([]);
  });

  test('a path that names its directory reaches it, a lookalike word does not', () => {
    const importer = 'applications/interborough/src/routes/orders/orders-page.svelte';
    expect(
      run([grid], { [importer]: "import x from '@lostgradient/cinder/components/data-grid/x.ts'" })
        .unreached,
    ).toEqual([]);
    expect(run([grid], { [importer]: 'DataGridProps MyDataGrid DataGrids' }).unreached).toEqual([
      grid,
    ]);
  });

  test('a file outside the searched sources, or a test or document, reaches nothing', () => {
    expect(
      run([grid], {
        'testing/browser-fixtures/src/fixtures/data-grid/orders.svelte': 'DataGrid',
        'components/chat/browser/host.ts': 'DataGrid',
        'applications/interborough/src/routes/orders/orders-page.test.ts': 'DataGrid',
        'applications/interborough/src/routes/orders/orders-page.spec.ts': 'DataGrid',
        'applications/interborough/src/routes/orders/helper.test-support.ts': 'DataGrid',
        'applications/interborough/src/routes/orders/notes.md': 'DataGrid',
        'applications/interborough/src/routes/orders/data.json': 'DataGrid',
        [`${core}/test/fixtures/live-fixture.svelte`]: 'DataGrid',
        // A product file whose name only resembles a test is a source.
      }).unreached,
    ).toEqual([grid]);
    expect(
      run([grid], { 'applications/interborough/src/routes/orders/order-spec.ts': 'DataGrid' })
        .unreached,
    ).toEqual([]);
  });

  test('a component reached only through another component is reached', () => {
    // Dropdown renders Popover, and Interborough renders Dropdown without ever naming Popover.
    const popover = path('popover');
    expect(run([popover]).unreached).toEqual([popover]);
    const dropdown = { 'applications/interborough/src/routes/menu/page.svelte': 'Dropdown' };
    expect(run([popover], dropdown).unreached).toEqual([]);
    // Through two components, and with the referencing component reached after the first layer.
    expect(
      run([popover], {
        [`${core}/components/dropdown/dropdown.svelte`]:
          "import x from '../menu/menu.svelte'; // Popover",
        'plugins/inspectors/src/page.svelte': 'Menu',
      }).unreached,
    ).toEqual([]);
    // The chain stops at a component nothing reaches.
    expect(
      run([popover], {
        [`${core}/components/hidden/hidden.svelte`]: 'Dropdown',
      }).unreached,
    ).toEqual([popover]);
  });

  test('a cycle of components that nothing reaches terminates as unreached', () => {
    const popover = path('popover');
    expect(
      run([popover], {
        [`${core}/components/popover/popover.svelte`]:
          "import x from '../dropdown/dropdown.svelte'",
      }).unreached,
    ).toEqual([popover]);
  });

  test('a directory the barrel exports without a list of names counts as reached', () => {
    expect(run([path('wildcard')]).unreached).toEqual([]);
    // A namespace export has one name, which is judged like any named export.
    const everything = path('everything');
    expect(run([everything]).unreached).toEqual([everything]);
    expect(
      run([everything], { 'plugins/inspectors/src/page.svelte': 'Everything.Thing' }).unreached,
    ).toEqual([]);
    // A directory the barrel does not export is judged by its path alone.
    const hidden = path('hidden');
    expect(run([hidden]).unreached).toEqual([hidden]);
  });

  test('every directory of a package without a barrel counts as reached', () => {
    expect(run(['components/terminal/src/lib/components/shell/shell.svelte']).unreached).toEqual(
      [],
    );
    expect(run([`${chat}/lib/components/chat/chat.svelte`]).unreached).toEqual([]);
  });

  test('a directory the head tree no longer holds counts as reached', () => {
    expect(run([path('removed')]).unreached).toEqual([]);
  });

  test('a path outside a component directory is never unreached, and costs no search', () => {
    const result = run([`${core}/utilities/format.ts`, `${core}/tokens/colors.ts`]);
    expect(result.unreached).toEqual([]);
    expect(result.commands).toEqual([]);
  });

  test('the number of searches follows the layers, not the changed paths', () => {
    const searches = (paths: string[]) =>
      run(paths).commands.filter(({ text }) => text.startsWith('grep ')).length;
    // A reached component is decided by its first layer; so are many.
    expect(searches([path('button')])).toBe(2);
    expect(searches([path('button'), grid, path('hidden'), path('everything')])).toBe(2);
    // Each layer of components that depend on an undecided one adds its own pair of searches.
    expect(searches([path('popover')])).toBe(4);
  });

  test('an unreadable tree is an error, never unreached', () => {
    for (const fail of ['show', 'ls-tree', 'grep'])
      expect(() => run([grid], {}, { fail })).toThrow('could not read');
  });
});
