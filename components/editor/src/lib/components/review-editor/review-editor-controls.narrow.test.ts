import { describe, expect, test } from 'bun:test';

describe('review editor controls at a phone width', () => {
  test('the dividers give way when the leading group wraps, so no row ends on one', async () => {
    const source = await Bun.file(
      new URL('./review-editor-controls.svelte', import.meta.url),
    ).text();
    const start = source.indexOf('@container (max-width: 24rem)');
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf('@container (max-width: 34rem)'));
    expect(block).toMatch(/\.controls-separator \{\s*display: none;/);
  });
});
