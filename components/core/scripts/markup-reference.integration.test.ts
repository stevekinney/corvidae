import { readFile } from 'node:fs/promises';

import { expect, test } from 'bun:test';

import { markupReferencePath, renderMarkupReference } from './markup-reference.ts';

// Rendering starts a server-side Svelte process, so it runs at module scope, off the per-test clock.
const rendered = await renderMarkupReference();
const published = await readFile(markupReferencePath, 'utf8');

test('a highlighted block keeps the line breaks inside its pre', () => {
  // The block has no line numbers, so only the line breaks between its spans separate the lines.
  const content =
    /Example `code-block\/static-markup`:\n\n```html\n[\s\S]*?<pre\b[^>]*>([\s\S]*?)<\/pre>/.exec(
      rendered,
    )?.[1];
  const lines = content?.split('\n') ?? [];
  expect(lines.map((line) => line.replace(/^<code>/, '').slice(0, 19))).toEqual([
    '<span class="line">',
    '<span class="line">',
    '<span class="line">',
  ]);
});

test('markup-reference.md matches what the components render now', () => {
  // On failure, regenerate with: bun scripts/markup-reference.ts --write
  expect(rendered).toBe(published);
});
