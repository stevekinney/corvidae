import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./sparkbar.css', import.meta.url), 'utf8');

describe('Sparkbar trend line', () => {
  test('the axis captions share the plot inset so the last one does not hang past the line', () => {
    const plot = css.match(/\.cinder-sparkbar__plot \{[^}]*margin-inline: ([^;]+);/)?.[1];
    const axis = css.match(/\.cinder-sparkbar__axis \{[^}]*margin-inline: ([^;]+);/)?.[1];
    expect(plot).toBeDefined();
    expect(axis).toBe(plot);
    // Edge to edge, so the trend lines up with the bars stacked around it.
    expect(plot).toBe('0');
  });
});
