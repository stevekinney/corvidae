import { describe, expect, test } from 'bun:test';

/**
 * The required marker is a dot in the label's own color. The control exposes its required state.
 * `_field-label.css` styles it and `_internal/required-marker.svelte` draws it. The scan of every
 * Svelte source that renders the marker walks the source tree, so it lives in
 * `required-marker.slow.test.ts`.
 */
describe('required marker', () => {
  test('the marker takes the label color, not the danger color, and stays on the label line', async () => {
    const css = await Bun.file(new URL('./components/_field-label.css', import.meta.url)).text();
    const rule = css.slice(css.indexOf('.cinder-_required-marker {'));
    const body = rule.slice(0, rule.indexOf('}'));
    expect(body).toContain('color: inherit;');
    expect(body).toContain('white-space: nowrap;');
    expect(css).not.toContain('status-danger');
    expect(css).not.toContain('border-radius');
  });

  test('the dot is the label size, heavier, on the baseline and adds no line height', async () => {
    const css = await Bun.file(new URL('./components/_field-label.css', import.meta.url)).text();
    const start = css.indexOf('.cinder-_required-marker__glyph {');
    expect(start).toBeGreaterThan(-1);
    const body = css.slice(start, css.indexOf('}', start));
    expect(body).toContain('font-size: 1em;');
    expect(body).toContain('vertical-align: baseline;');
    expect(body).toContain('font-weight: var(--cinder-font-semibold);');
    expect(body).toContain('line-height: 0;');
    expect(body).not.toContain('color:');
    expect(css).toContain("content: '•' / '';");
  });
});
