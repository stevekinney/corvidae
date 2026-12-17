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

  test('the trailing actions stay level with the first row when the leading group wraps', async () => {
    const source = await Bun.file(
      new URL('./review-editor-controls.svelte', import.meta.url),
    ).text();
    const start = source.indexOf('@container (max-width: 24rem)');
    const block = source.slice(start, source.indexOf('@container (max-width: 34rem)'));
    expect(block).toMatch(/\.controls-trailing \{\s*align-self: flex-start;/);
  });

  test('the comment list is flat rows divided by hairlines, not nested cards', async () => {
    const source = await Bun.file(new URL('./comment-sidebar.svelte', import.meta.url)).text();
    const rule = source.slice(source.indexOf('.thread-row {'), source.indexOf('.thread-item {'));
    expect(rule).toContain('border-block-end');
    expect(rule).not.toMatch(/border-radius/);
    expect(rule).not.toMatch(/background: var\(--cinder-surface\)/);
  });
});
