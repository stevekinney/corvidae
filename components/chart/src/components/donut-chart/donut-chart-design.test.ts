import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./donut-chart.css', import.meta.url), 'utf8');

describe('DonutChart centre caption', () => {
  test('the caption is at least text-sm, so it stays above 12px after the drawing scales down', () => {
    expect(css).toMatch(/\.cinder-donut-chart__label \{[^}]*font-size: var\(--cinder-text-sm\)/);
  });
});
