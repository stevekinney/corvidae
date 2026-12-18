import { describe, expect, test } from 'bun:test';

import {
  RADAR_MINIMUM_RADIUS,
  labelAnchor,
  layoutRadar,
  niceMaximum,
  polygonPoints,
  vertexPoint,
  wrapLabel,
} from './radar-chart-geometry.ts';

describe('niceMaximum', () => {
  test.each([
    [0, 1],
    [-4, 1],
    [Number.NaN, 1],
    [Number.POSITIVE_INFINITY, 1],
    [7, 10],
    [73, 100],
    [0.42, 0.5],
    [1200, 2000],
    [2.2, 2.5],
    [100, 100],
  ])('rounds %p up to %p', (value, expected) => {
    expect(niceMaximum(value)).toBe(expected);
  });
});

describe('vertexPoint', () => {
  test('puts the first axis at 12 o clock and runs clockwise', () => {
    const top = vertexPoint(0, 4, 100, 1, 150, 150);
    expect(top.x).toBeCloseTo(150);
    expect(top.y).toBeCloseTo(50);
    const right = vertexPoint(1, 4, 100, 1, 150, 150);
    expect(right.x).toBeCloseTo(250);
    expect(right.y).toBeCloseTo(150);
  });

  test('scales by fraction and rounds polygon points', () => {
    expect(polygonPoints([vertexPoint(0, 4, 100, 0.5), { x: 1.234, y: 5.678 }])).toBe(
      '0,-50 1.23,5.68',
    );
  });
});

describe('labelAnchor', () => {
  test('is middle near vertical and start or end on each side', () => {
    expect(labelAnchor(-Math.PI / 2)).toBe('middle');
    expect(labelAnchor(0)).toBe('start');
    expect(labelAnchor(Math.PI)).toBe('end');
  });
});

describe('wrapLabel', () => {
  test('leaves short labels alone and wraps long ones onto two lines at most', () => {
    expect(wrapLabel('Speed', 200)).toEqual(['Speed']);
    const wrapped = wrapLabel('Customer satisfaction and retention over time', 120);
    expect(wrapped.length).toBeLessThanOrEqual(2);
    expect(wrapped.at(-1)).toEndWith('…');
  });

  test('truncates a single long word', () => {
    expect(wrapLabel('Supercalifragilistic', 60)).toEqual(['Superca…']);
  });
});

describe('layoutRadar', () => {
  const labels = ['Customer satisfaction', 'Reliability and uptime', 'Comfort', 'Safety', 'Design'];

  test('keeps the radius at or above the floor and every label anchor inside a tiny container', () => {
    const layout = layoutRadar({ width: 120, height: 320, axisLabels: labels });
    expect(layout.radius).toBeGreaterThanOrEqual(RADAR_MINIMUM_RADIUS);
    for (const label of layout.labels) {
      expect(label.x).toBeGreaterThanOrEqual(0);
      expect(label.x).toBeLessThanOrEqual(120);
      expect(label.lines.length).toBeLessThanOrEqual(2);
    }
  });

  test('a phone-width hexagon keeps a plot radius of at least 90px', () => {
    const layout = layoutRadar({
      width: 343,
      height: 320,
      axisLabels: ['Speed', 'Reliability', 'Comfort', 'Safety', 'Efficiency', 'Design'],
    });
    expect(layout.radius).toBeGreaterThanOrEqual(90);
  });

  test('uses more of a wide container', () => {
    const narrow = layoutRadar({ width: 200, height: 320, axisLabels: labels });
    const wide = layoutRadar({ width: 640, height: 320, axisLabels: labels });
    expect(wide.radius).toBeGreaterThan(narrow.radius);
    expect(wide.centerX).toBe(320);
    expect(wide.centerY).toBe(160);
  });
});
