import { describe, expect, test } from 'bun:test';
import { basename, join } from 'node:path';

import { cssImportOrder, familyPackages } from './css-import-order.ts';
import { discoverCinderComponentDirectories } from './lib/component-families.ts';

/**
 * A component that renders another component gets its styles with it, because each `.svelte` file
 * imports its own stylesheet. A component that only borrows another's classes, or whose parts the
 * application renders, has to import those stylesheets itself. Nothing in the module graph would
 * notice if one of these went missing, so they are listed here.
 */
const BORROWED: Readonly<Record<string, readonly string[]>> = {
  accordion: ['accordion-item'],
  'choice-grid': ['choice-grid-item'],
  'command-menu': ['command-item'],
  'command-palette': ['command-item'],
  'context-menu': ['dropdown'],
  feed: ['feed-boundary', 'feed-event'],
  'form-actions': ['button'],
  'grid-list': ['checkbox'],
  input: ['form-field'],
  'menu-bar': ['dropdown'],
  'phone-input': ['form-field'],
  'schema-form': ['textarea'],
  'segmented-control': ['form-field', 'radio-indicator'],
  select: ['form-field', 'native-select'],
  'setting-row': ['button', 'form-field'],
  'shortcut-field': ['form-field'],
  'side-navigation': ['navigation-item', 'side-navigation-group', 'side-navigation-item'],
  skeleton: ['stacked-list-item', 'status-dot'],
  'statistic-group': ['statistic'],
  table: ['table-body', 'table-cell', 'table-header', 'table-header-cell', 'table-row'],
  tabs: ['tab', 'tab-list', 'tab-panel'],
  textarea: ['form-field'],
};

const core = join(import.meta.dir, '../../../components/core');
const packages = familyPackages(core);
const directories = new Map(
  discoverCinderComponentDirectories().map(({ name, directory }) => [name, directory]),
);

/** The stylesheets a component loads, by name, in the order they are evaluated. */
function stylesheetsOf(name: string): string[] {
  const directory = directories.get(name);
  if (directory === undefined) throw new Error(`No component is named ${name}.`);
  return cssImportOrder(join(directory, `${name}.svelte`), packages).map((file) =>
    basename(file, '.css'),
  );
}

describe('a component loads the styles it borrows, and its own after them', () => {
  test.each(Object.entries(BORROWED))('%s', (name, borrowed) => {
    const loaded = stylesheetsOf(name);
    expect(loaded).toEqual(expect.arrayContaining([...borrowed]));
    expect(loaded.at(-1)).toBe(name);
  });
});
