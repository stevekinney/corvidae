/**
 * COR-3654: a citation sits in a sentence, so everything it serves has to be allowed inside a
 * paragraph. The server render fails on anything written to standard error, which is where Svelte
 * reports markup a browser would move.
 */
import { fileURLToPath } from 'node:url';

import { renderSvelteOnServer } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

// At module scope: a server render starts a process.
const outcome = await renderSvelteOnServer(
  fileURLToPath(new URL('./examples/in-a-sentence.example.svelte', import.meta.url)),
).then(
  (html) => ({ html, warning: undefined }),
  (error: unknown) => ({ html: '', warning: String(error) }),
);

test('markers in a sentence render on the server with no warning', () => {
  expect(outcome.warning).toBeUndefined();
  expect(outcome.html).toContain('<span class="cinder-popover__trigger"');
});
