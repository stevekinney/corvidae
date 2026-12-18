import { describe, expect, test } from 'bun:test';

// A table wider than its box used to cut its last visible column hard against the frame with no
// cue at 375px. The framed scroll box now draws the fade on its own pinned edge while it overflows.

const css = await Bun.file(new URL('./table.css', import.meta.url)).text();

describe('a framed table that overflows fades its last visible column', () => {
  test('the pinned edge draws an inline-end fade while the box has more to scroll to', () => {
    const rule = css.match(
      /\.cinder-table-scroll:not\(\[data-cinder-frameless\]\)\[data-cinder-overflows-inline-end\]::before\s*\{([^}]*)\}/s,
    );
    expect(rule, 'the overflow fade rule exists').not.toBeNull();
    expect(rule![1]).toContain('linear-gradient');
    expect(rule![1]).toContain('to right');
    expect(rule![1]).toContain('var(--_cinder-scroll-fade-color)');
  });

  test('a right-to-left table fades toward the inline end, the left', () => {
    expect(css).toMatch(
      /\[data-cinder-overflows-inline-end\]:is\(\s*\[dir='rtl'\],\s*\[dir='rtl'\] \*\s*\)::before\s*\{[^}]*to left/s,
    );
  });
});
