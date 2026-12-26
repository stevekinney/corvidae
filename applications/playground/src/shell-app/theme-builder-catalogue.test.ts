import { describe, expect, it } from 'bun:test';

import { TOKEN_REGISTRY } from '@lostgradient/cinder';

import {
  CATALOGUE_GROUPS,
  catalogueRowByPath,
  catalogueRows,
  describeValue,
  filterRows,
  filterRowsBy,
  NO_FILTERS,
  rowsInGroup,
  sectionsOf,
  startingSelection,
} from './theme-builder-catalogue.ts';

describe('the token catalogue', () => {
  it('lists every public registry entry exactly once', () => {
    const publicEntries = TOKEN_REGISTRY.entries.filter((entry) => entry.public);
    const paths = catalogueRows.map((row) => row.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.toSorted()).toEqual(publicEntries.map((entry) => entry.path).toSorted());
  });

  it('says what a token is for in one sentence, without the history behind its value', () => {
    expect(catalogueRowByPath('surface.canvas')?.description).toBe(
      'Page canvas background, distinct from `surface.base` (a card body).',
    );
    // A stop inside a number is not the end of the sentence.
    expect(catalogueRowByPath('border.contrast')?.description).toEndWith(
      'every surface a control sits on.',
    );
    const historical = catalogueRows.filter((row) =>
      /\b(owner|audit|COR-\d+)\b|\d{4}-\d{2}-\d{2}/i.test(row.description),
    );
    expect(historical.map((row) => row.path)).toEqual([]);
  });

  it('partitions the rows across the rail groups', () => {
    const total = CATALOGUE_GROUPS.reduce((sum, group) => sum + rowsInGroup(group.id).length, 0);
    expect(total).toBe(catalogueRows.length);
    expect(rowsInGroup('components').every((row) => row.cssProperty.startsWith('--cinder-'))).toBe(
      true,
    );
  });

  it('filters radius tokens by name, path, property, or type', () => {
    const radius = filterRows(rowsInGroup('foundations'), 'radius');
    expect(radius.length).toBeGreaterThan(0);
    expect(
      radius.every((row) => `${row.path}${row.cssProperty}${row.type}`.includes('radius')),
    ).toBe(true);
    expect(filterRows(catalogueRows, '  ')).toBe(catalogueRows);
    expect(filterRows(catalogueRows, 'zzz-no-such-token')).toEqual([]);
  });

  it('orders the rail groups Foundations, Semantic, Components, Source', () => {
    expect(CATALOGUE_GROUPS.map((group) => group.id)).toEqual([
      'foundations',
      'semantic',
      'components',
      'source',
    ]);
    expect(rowsInGroup('source')).toEqual([]);
  });

  it('searches by component and by effective type', () => {
    const button = filterRows(catalogueRows, 'button');
    expect(button.some((row) => row.component === 'button')).toBe(true);
    const dimensions = filterRows(catalogueRows, 'dimension');
    expect(dimensions.length).toBeGreaterThan(0);
    expect(
      dimensions.every((row) => row.type === 'dimension' || row.name.includes('imension')),
    ).toBe(true);
  });

  it('filters changed, alias, and recipe tokens, all of which must hold', () => {
    const aliases = filterRowsBy(catalogueRows, { ...NO_FILTERS, alias: true }, new Set());
    expect(aliases.length).toBeGreaterThan(0);
    expect(aliases.every((row) => row.aliases.length > 0)).toBe(true);
    const recipes = filterRowsBy(catalogueRows, { ...NO_FILTERS, recipe: true }, new Set());
    expect(recipes.length).toBeGreaterThan(0);
    expect(recipes.every((row) => row.edit === 'recipe')).toBe(true);
    const first = catalogueRows[0]!.path;
    expect(
      filterRowsBy(catalogueRows, { ...NO_FILTERS, changed: true }, new Set([first])).map(
        (row) => row.path,
      ),
    ).toEqual([first]);
    expect(filterRowsBy(catalogueRows, NO_FILTERS, new Set())).toBe(catalogueRows);
  });

  it('lists the spacing scale in step order, the 1 step among its neighbours', () => {
    const spacing = rowsInGroup('foundations')
      .filter((row) => row.path.startsWith('space.'))
      .map((row) => row.path);
    expect(spacing.slice(0, 4)).toEqual(['space.0', 'space.0-5', 'space.one', 'space.1-5']);
    expect(spacing.at(-1)).toBe('space.32');
  });

  // UX audit C4: the brand color leads Colors, and sets few products touch come after the rest.
  it('orders Colors from the brand color to the specialist sets', () => {
    const ids = sectionsOf(rowsInGroup('semantic')).map((section) => section.id);
    expect(ids[0]).toBe('accent');
    for (const specialist of ['terminal', 'checker', 'skeleton', 'scroll-shadow']) {
      expect(ids.indexOf(specialist)).toBeGreaterThan(ids.indexOf('status'));
    }
    const foundations = sectionsOf(rowsInGroup('foundations')).map((section) => section.id);
    expect(foundations.indexOf('z')).toBeGreaterThan(foundations.indexOf('font'));
  });

  it('names a half step with a decimal point, as the scale writes it', () => {
    expect(catalogueRowByPath('space.0-5')?.name).toBe('Space 0.5');
    expect(catalogueRowByPath('space.2-5')?.name).toBe('Space 2.5');
  });

  it('sections a group by its first path segment, with numeric steps in numeric order', () => {
    const sections = sectionsOf(rowsInGroup('foundations'));
    const space = sections.find((section) => section.id === 'space');
    expect(space?.label).toBe('Space');
    const labels = space!.rows.map((entry) => entry.label);
    // A step named in words sorts with the numbers (UX audit C4): it once came after 32.
    expect(labels.slice(0, 5)).toEqual(['0', '0.5', 'One', '1.5', '2']);
    expect(sections.flatMap((section) => section.rows).length).toBe(
      rowsInGroup('foundations').length,
    );
  });

  it('sections component tokens by component', () => {
    const button = sectionsOf(rowsInGroup('components')).find((section) => section.id === 'button');
    expect(button?.label).toBe('Button');
    expect(button?.rows[0]?.label).toBe('Background');
  });

  it('names each row in words, so no list entry reads as a code path', () => {
    for (const group of ['foundations', 'semantic', 'components'] as const) {
      for (const { row, label } of sectionsOf(rowsInGroup(group)).flatMap(({ rows }) => rows)) {
        // A dot is left only inside a number, such as 0.5, and the spoken name ends the same way.
        expect(label).not.toMatch(/[a-z]\.|\.[a-z]|-/i);
        expect(row.name.toLowerCase()).toEndWith(label.toLowerCase());
      }
    }
  });

  it('finds the accent for "brand" and "primary", and the radius for "corner"', () => {
    const colors = rowsInGroup('semantic');
    for (const word of ['brand', 'Primary ']) {
      expect(filterRows(colors, word).map((row) => row.path)).toContain('accent.solid');
    }
    const foundations = rowsInGroup('foundations');
    expect(filterRows(foundations, 'corner').length).toBe(filterRows(foundations, 'radius').length);
    expect(filterRows(colors, 'toString')).toEqual([]);
  });

  it('opens on the accent color', () => {
    expect(startingSelection()).toEqual({ group: 'semantic', path: 'accent.solid' });
  });
});

describe('describeValue', () => {
  it('names the tokens a derived color is made from, by their paths', () => {
    expect(describeValue('var(--cinder-surface-raised)')).toBe('same as surface.raised');
    expect(describeValue('oklch(from var(--cinder-accent-solid) calc(l - 0.08) c h)')).toBe(
      'from accent.solid',
    );
    expect(
      describeValue('color-mix(in oklch, var(--cinder-accent-solid) 12%, var(--cinder-surface))'),
    ).toBe('accent.solid + surface.base');
    // A mix with one token is still derived from it, not the token itself.
    expect(describeValue('color-mix(in oklch, var(--cinder-accent-solid) 30%, transparent)')).toBe(
      'from accent.solid',
    );
  });

  it('writes a color as the editor does, and keeps any other literal as it is', () => {
    expect(describeValue('oklch(45.73% 0.12568 150.069)')).toBe('oklch(0.457 0.126 150.1)');
    expect(describeValue('0.5rem')).toBe('0.5rem');
    // Any type: a radius alias reads as the path the list shows, not its CSS name.
    expect(describeValue('var(--cinder-radius-md)')).toBe('same as radius.medium');
  });
});
