import { describe, expect, test } from 'bun:test';

/**
 * The required marker is a red dot, not an asterisk (COR-1814, revision 24d). `_field-label.css`
 * draws it. The scan of every Svelte source that renders the marker walks the source tree, so it
 * lives in `required-marker.slow.test.ts`.
 */
describe('required marker', () => {
  test('the marker is a 0.5rem dot in the danger solid color', async () => {
    const css = await Bun.file(new URL('./components/_field-label.css', import.meta.url)).text();
    expect(css).toContain('inline-size: 0.5rem;');
    expect(css).toContain('block-size: 0.5rem;');
    expect(css).toContain('background: var(--cinder-status-danger-solid);');
  });
});
