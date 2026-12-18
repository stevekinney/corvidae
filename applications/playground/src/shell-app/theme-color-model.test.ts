import { describe, expect, it } from 'bun:test';

import {
  authoredText,
  displayText,
  parseColorText,
  withChannel,
  type DtcgColor,
} from './theme-color-model.ts';

function parsed(text: string): DtcgColor {
  const result = parseColorText(text);
  if (!result.ok) throw new Error(result.message);
  return result.color;
}

describe('a color as a person reads it', () => {
  it('keeps the hex that was typed rather than rewriting it into channels', () => {
    expect(displayText(parsed('#E11D48'))).toBe('#e11d48');
    expect(authoredText(parsed('#e11d48'))).toContain('srgb');
  });

  it('never shows a hex that no longer says what the channels say', () => {
    const typed = parsed('#e11d48');
    expect(displayText(withChannel(typed, 0, 0.5))).not.toContain('#');
    expect(displayText({ ...typed, components: [0.1, 0.2, 0.3] })).not.toContain('#e11d48');
    const p3: DtcgColor = { colorSpace: 'display-p3', components: [0.2, 0.3, 0.9], hex: '#2a4de6' };
    expect(displayText(p3)).toBe('color(display-p3 0.2 0.3 0.9)');
  });

  it('rounds a dragged OKLCH value to three places, and its hue to one', () => {
    const dragged: DtcgColor = { colorSpace: 'oklch', components: [0.52715, 0.11643, 269.3127] };
    expect(displayText(dragged)).toBe('oklch(0.527 0.116 269.3)');
  });

  it('keeps a translucent color translucent, so a hex never drops its alpha', () => {
    const translucent: DtcgColor = { ...parsed('#e11d48'), alpha: 0.5 };
    expect(displayText(translucent)).toContain('/ 0.5');
  });
});
