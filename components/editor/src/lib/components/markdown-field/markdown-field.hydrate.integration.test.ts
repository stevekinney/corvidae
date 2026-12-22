/**
 * A form submitted before the field hydrates has only the server's markup, so that markup has to
 * carry the value in a native control. A browser fixture mounts on the client and cannot show this.
 */

import { describe, expect, test } from 'bun:test';

import { prepareSvelteServerSource, renderSvelteOnServer } from '@lostgradient/testing';

const sourcePath = new URL('./markdown-field.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(sourcePath);
const html = await renderSvelteOnServer(sourcePath, {
  id: 'notes',
  name: 'notes',
  form: 'elsewhere',
  value: 'Saved **text**',
});

describe('MarkdownField server rendering', () => {
  test('submits the rendered value through a hidden input', () => {
    const input = /<input type="hidden"[^>]*>/.exec(html)?.[0] ?? '';
    expect(input).toContain('name="notes"');
    expect(input).toContain('form="elsewhere"');
    expect(input).toContain('value="Saved **text**"');
  });
});
