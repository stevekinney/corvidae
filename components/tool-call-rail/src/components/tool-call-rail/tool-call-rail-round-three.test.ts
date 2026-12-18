import { describe, expect, test } from 'bun:test';

// The row tooltip opened above its row, over the group header's counts. It opens below, over the
// next row's quiet argument text, and the summary and "show more" rings are drawn inside the rail
// (which clips at its inline-start edge).

const css = await Bun.file(new URL('./tool-call-rail.css', import.meta.url)).text();
const markup = await Bun.file(new URL('./tool-call-rail.svelte', import.meta.url)).text();

describe('ToolCallRail round three', () => {
  test('its row tooltips open below the row', () => {
    expect(markup).not.toContain('placement="top"');
    expect(markup.match(/placement="bottom"/g)).toHaveLength(2);
  });

  test('the summary and show-more rings are inset', () => {
    expect(css).toMatch(
      /button\.cinder-tool-call-rail__summary:focus-visible,\s*\.cinder-tool-call-rail__more:focus-visible[^{]*\{[^}]*outline-offset: calc\(-1 \* var\(--cinder-ring-width\)\);[^}]*box-shadow: inset 0 0 0/s,
    );
  });
});
