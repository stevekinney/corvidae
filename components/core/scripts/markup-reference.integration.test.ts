import { readFile } from 'node:fs/promises';

import { expect, test } from 'bun:test';

import { markupReferencePath, renderMarkupReference } from './markup-reference.ts';

// Rendering starts a server-side Svelte process, so it runs at module scope, off the per-test clock.
const rendered = await renderMarkupReference();
const published = await readFile(markupReferencePath, 'utf8');

test('markup-reference.md matches what the components render now', () => {
  // On failure, regenerate with: bun scripts/markup-reference.ts --write
  expect(rendered).toBe(published);
});
