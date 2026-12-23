import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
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
  dropdown: ['button'],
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

/** The shared partials in the base every application loads: their classes are for its own markup. */
const PUBLIC_PARTIALS = new Set(['_group-label', '_scroll-edge-fade', '_translucent-surface']);

const foundationPartials = join(core, '../foundation/src/styles/components');
const withoutComments = (source: string): string =>
  source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

/** Each component-only partial, and a pattern that matches any class it styles. */
const COMPONENT_PARTIALS = [...new Glob('_*.css').scanSync(foundationPartials)]
  .map((file) => basename(file, '.css'))
  .filter((name) => !PUBLIC_PARTIALS.has(name))
  .map((name) => {
    const css = withoutComments(readFileSync(join(foundationPartials, `${name}.css`), 'utf8'));
    const classes = new Set([...css.matchAll(/\.(cinder-[\w-]+)/g)].map((match) => match[1]));
    return { name, usesClass: new RegExp(`(?<![\\w.-])(?:${[...classes].join('|')})(?![\\w-])`) };
  });

describe('a component file that writes a shared partial class imports the partial', () => {
  test('every component-only partial is used, and by no file that leaves it out', () => {
    const used = new Set<string>();
    const missing: string[] = [];
    const repository = join(core, '../..');
    for (const file of new Glob('components/*/src/**/*.svelte').scanSync(repository)) {
      if (/\/(?:examples|fixtures|test)\/|components\/examples\//.test(file)) continue;
      const source = readFileSync(join(repository, file), 'utf8');
      const markup = withoutComments(source).replace(/<style[\s\S]*?<\/style>/g, '');
      for (const { name, usesClass } of COMPONENT_PARTIALS) {
        if (!usesClass.test(markup)) continue;
        used.add(name);
        // Foundation's own files name the partial by path, because a package can't import itself.
        const specifiers = [
          `@lostgradient/foundation/components/${name}`,
          `../styles/components/${name}`,
        ];
        if (!specifiers.some((specifier) => source.includes(`import '${specifier}.css';`))) {
          missing.push(`${file}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
    expect([...used].toSorted()).toEqual(COMPONENT_PARTIALS.map(({ name }) => name).toSorted());
  });

  test('the base imports only the public partials', () => {
    const base = readFileSync(join(core, 'src/styles/index.css'), 'utf8');
    const imported = [...base.matchAll(/foundation\/components\/([\w-]+)\.css'/g)].map(
      (match) => match[1]!,
    );
    expect(imported.toSorted()).toEqual([...PUBLIC_PARTIALS].toSorted());
  });
});
