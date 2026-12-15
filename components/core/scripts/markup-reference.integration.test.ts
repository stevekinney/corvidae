import { readFile } from 'node:fs/promises';

import { expect, test } from 'bun:test';

import {
  markupReferenceComponents,
  markupReferencePath,
  renderMarkupReference,
} from './markup-reference.ts';

// The components COR-3152 requires; removing one from the reference fails here.
const requiredComponents = [
  'description-list',
  'setting-row',
  'docked-action-bar',
  'segmented-control',
  'form-actions',
  'empty-state',
  'action-row',
  'card',
  'button',
  'badge',
  'callout',
  'stacked-list-item',
  'edge-to-edge-list',
];

test('the reference covers every required layout component', () => {
  const covered = markupReferenceComponents.map(({ component }) => component);
  expect(covered).toEqual(expect.arrayContaining(requiredComponents));
});

test('markup-reference.md matches what the components render now', async () => {
  const published = await readFile(markupReferencePath, 'utf8');
  const rendered = await renderMarkupReference();
  // On failure, regenerate with: bun scripts/markup-reference.ts --write
  expect(rendered).toBe(published);
}, 120_000);
