import { readFile } from 'node:fs/promises';

import { expect, test } from 'bun:test';

import { markupReferencePath, renderMarkupReference } from './markup-reference.ts';

test('markup-reference.md matches what the components render now', async () => {
  const published = await readFile(markupReferencePath, 'utf8');
  const rendered = await renderMarkupReference();
  // On failure, regenerate with: bun scripts/markup-reference.ts --write
  expect(rendered).toBe(published);
}, 120_000);
