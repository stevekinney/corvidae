import { describe, expect, test } from 'bun:test';

const source = await Bun.file(new URL('./settings-frame.svelte', import.meta.url)).text();

/** The declarations of the rule that styles `selector` in the component's own `<style>` block. */
function ruleOf(selector: string): string {
  const style = source.slice(source.indexOf('<style>'));
  const start = style.indexOf(`${selector} {`);
  expect(start, `${selector} has a rule`).toBeGreaterThanOrEqual(0);
  return style.slice(start, style.indexOf('}', start));
}

describe('the settings frame', () => {
  test('adds no padding of its own around the page, because the shell outlet pads every page', () => {
    // The outlet is the one place that pads a page (`tests/e2e/37-visual-system.spec.ts`), so a
    // page root that pads itself doubles the space above its heading.
    expect(ruleOf('.weft-settings')).not.toMatch(/padding/);
  });

  test('gives every section the one reading width and knows no page by name (COR-2509)', () => {
    const style = source.slice(source.indexOf('<style>'));
    // A page is never selected by its name.
    expect(style).not.toMatch(/data-page/);
    expect(ruleOf('.weft-settings')).toMatch(
      /--ib-settings-measure:\s*var\(--ib-settings-content-width\)/,
    );
    // No section asks for a wider column: the list beside a detail sits in the same one.
    expect(source).not.toMatch(/data-measure/);
  });

  test('keeps the navigation at one height whether or not the restart notice shows', () => {
    // The navigation spans every row and the notice sits in the content column, so a pending
    // restart moves the content and never the navigation.
    const rule = ruleOf('.weft-settings');
    expect(rule).toMatch(/'nav banner'/);
    expect(rule).toMatch(/'nav header'/);
    expect(rule).toMatch(/'nav content'/);
  });
});
