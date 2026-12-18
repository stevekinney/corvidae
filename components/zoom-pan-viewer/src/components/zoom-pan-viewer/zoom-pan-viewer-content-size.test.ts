import { describe, expect, test } from 'bun:test';

// A fixed-size diagram was shrunk to the stage's width on a phone, taking its 16px labels to 8px.
// The viewport keeps the content's own size and centres content narrower than the stage.

const css = await Bun.file(new URL('./zoom-pan-viewer.css', import.meta.url)).text();
const markup = await Bun.file(new URL('./zoom-pan-viewer.svelte', import.meta.url)).text();

describe('ZoomPanViewer content size', () => {
  test('the viewport sizes to its content and centres it', () => {
    const rule = css.match(/\.cinder-zoom-pan-viewer__viewport \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('inline-size: max-content;');
    expect(rule).toContain('margin-inline: auto;');
  });

  test('the zoom controls are the default control size with a gap that is not a mis-tap', () => {
    expect(markup).not.toContain('size="sm"');
    expect(css).toMatch(/__controls \{[^}]*gap: var\(--cinder-space-2\);/s);
  });
});
