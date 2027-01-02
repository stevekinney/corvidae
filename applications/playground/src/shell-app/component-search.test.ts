/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import {
  catalogEntry,
  catalogParts,
  catalogSearchNames,
  catalogSections,
} from './component-catalog.ts';
import { rankComponents } from './component-search.ts';

const inventory = [
  'action-row',
  'alert',
  'alert-dialog',
  'button',
  'button-group',
  'icon-button',
  'json-schema-editor',
  'toggle-button',
];

function names(query: string, components: readonly string[] = inventory): string[] {
  return rankComponents(components, query).map((result) => result.name);
}

describe('rankComponents', () => {
  test('an empty or whitespace query lists every component in label order', () => {
    expect(names('')).toEqual([
      'action-row',
      'alert',
      'alert-dialog',
      'button',
      'button-group',
      'icon-button',
      'json-schema-editor',
      'toggle-button',
    ]);
    expect(names('   ')).toEqual(names(''));
  });

  test('ranks an exact match, then prefix matches, then substring matches', () => {
    expect(names('button')).toEqual(['button', 'button-group', 'icon-button', 'toggle-button']);
  });

  test('matches labels and slugs case-insensitively', () => {
    expect(names('ALERT D')).toEqual(['alert-dialog']);
    expect(names('Alert-Dialog')).toEqual(['alert-dialog']);
    expect(names('json schema')).toEqual(['json-schema-editor']);
  });

  test('an exact label match ranks in the exact tier', () => {
    expect(names('button group')).toEqual(['button-group']);
    expect(names('alert')).toEqual(['alert', 'alert-dialog']);
  });

  test('orders each tier by label, not by inventory order', () => {
    const shuffled = ['toggle-button', 'icon-button', 'button-group', 'button'];
    expect(names('button', shuffled)).toEqual([
      'button',
      'button-group',
      'icon-button',
      'toggle-button',
    ]);
  });

  test('lists each component once, at its best tier', () => {
    // "row" is a substring of the slug and the label; the result appears once.
    expect(names('row')).toEqual(['action-row']);
  });

  test('returns nothing when no label or slug matches', () => {
    expect(names('zebra')).toEqual([]);
  });

  test('every result carries its sidebar label and canonical documentation href', () => {
    expect(rankComponents(inventory, 'json')).toEqual([
      {
        name: 'json-schema-editor',
        label: 'JSON schema editor',
        href: '/page/json-schema-editor',
      },
    ]);
  });
});

describe('catalog search', () => {
  const all = catalogSections.flatMap((category) =>
    category.families.flatMap((family) => family.components.map(({ id }) => id)),
  );

  test.each([
    ['slash commands', 'command-menu'],
    ['editable cells', 'data-grid'],
    ['recurring opening hours', 'week-schedule'],
    ['missing browser permission', 'capability-gate'],
  ])('finds the documented option for %s', (query, component) => {
    expect(rankComponents(all, query)[0]?.name).toBe(component);
  });

  test('keeps canonical pages and links inline parts to their containing reference', () => {
    const entries = catalogSearchNames(['chat', 'select', 'grouped-list', 'tree']);
    expect(rankComponents(entries, 'chat conversation header')[0]?.href).toBe(
      '/page/chat-conversation-header',
    );
    expect(rankComponents(entries, 'Chat attachment preview')[0]?.href).toBe(
      '/page/chat#part-chat-attachment-preview',
    );
    expect(rankComponents(entries, 'platform picker')[0]?.href).toBe(
      '/page/select#part-native-select',
    );
    expect(rankComponents(entries, 'tree expand all')[0]?.href).toBe(
      '/page/tree#part-tree-expand-all',
    );
    expect(catalogParts('grouped-list').map(({ id }) => id)).toContain('grouped-list-item');
    expect(catalogEntry('action-row')?.component.parent).toBeUndefined();
  });

  test('uses unique fragment targets and resolves all declared parents without a cycle', () => {
    const anchors = catalogSections.flatMap((category) => [
      category.id,
      ...category.families.map(({ id }) => id),
    ]);
    expect(new Set(anchors).size).toBe(anchors.length);
    expect(new Set(all).size).toBe(all.length);
    for (const id of all) {
      let entry = catalogEntry(id);
      const visited = new Set([id]);
      while (entry?.component.parent !== undefined) {
        const parent = entry.component.parent;
        expect(visited.has(parent)).toBe(false);
        visited.add(parent);
        entry = catalogEntry(parent);
        expect(entry).toBeDefined();
      }
    }
  });
});
