import { describe, expect, test } from 'bun:test';

/**
 * The required marker is an asterisk in the label's own color with the word "required" for
 * assistive technology, never a red dot (decision of 2026-12-15, replacing COR-1814 revision 24d).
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
});
