import { describe, expect, test } from 'bun:test';
import { axisLabelStride } from './chart-layout.ts';

describe('axisLabelStride', () => {
  test('shows every label when each has room', () => {
    expect(axisLabelStride(['a', 'b', 'c'], 600)).toBe(1);
  });

  test('thins the axis out when labels would touch', () => {
    const labels = Array.from({ length: 10 }, (_, index) => `${index * 20} ms`);
    const stride = axisLabelStride(labels, 300);
    expect(stride).toBeGreaterThan(1);
    // The kept labels each get at least their own width plus the gap.
    expect((300 / labels.length) * stride).toBeGreaterThanOrEqual(5 * 7.2 + 12);
  });

  test('a longer label needs a longer stride in the same width', () => {
    const short = axisLabelStride(['1 Hz', '2 Hz', '3 Hz', '4 Hz', '5 Hz', '6 Hz'], 240);
    const long = axisLabelStride(
      ['1.1 kHz', '1.76 kHz', '2.2 kHz', '2.8 kHz', '3.3 kHz', '4 kHz'],
      240,
    );
    expect(long).toBeGreaterThanOrEqual(short);
  });

  test('one or no labels never thin out', () => {
    expect(axisLabelStride([], 100)).toBe(1);
    expect(axisLabelStride(['only'], 10)).toBe(1);
  });
});
