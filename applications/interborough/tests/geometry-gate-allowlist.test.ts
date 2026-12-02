import { expect, test } from 'bun:test';

import {
  compareGeometryAllowlist,
  outOfScopeGeometryEntries,
  type GeometryGateKey,
} from './e2e/geometry-gate-allowlist.ts';

test('reports both unexpected and stale findings across pointer profiles', () => {
  const fine: GeometryGateKey = {
    route: '/goals',
    width: 375,
    pointer: 'fine',
    rule: 'row-text-off-line',
    subject: 'button and span',
  };
  const touch: GeometryGateKey = { ...fine, pointer: 'touch' };
  expect(compareGeometryAllowlist([touch, touch], [fine])).toEqual({
    unexpected: [touch],
    stale: [fine],
  });
  expect(compareGeometryAllowlist([fine], [touch])).toEqual({ unexpected: [fine], stale: [touch] });
  expect(compareGeometryAllowlist([fine, fine], [fine])).toEqual({ unexpected: [], stale: [] });
  expect(() => compareGeometryAllowlist([fine], [fine, fine])).toThrow('Duplicate');
});

test('reports stale entries outside the measured routes, profiles, and rules', () => {
  const current: GeometryGateKey = {
    route: '/goals',
    width: 375,
    pointer: 'touch',
    rule: 'row-text-off-line',
    subject: 'button and span',
  };
  const removed = { ...current, route: '/removed' };
  const wrongProfile: GeometryGateKey = { ...current, width: 1280, pointer: 'touch' };
  const retiredRule = { ...current, rule: 'tooltip-far' };
  expect(
    outOfScopeGeometryEntries(
      [current, removed, wrongProfile, retiredRule],
      new Set(['/goals']),
      [
        { width: 375, pointer: 'touch' },
        { width: 1280, pointer: 'fine' },
      ],
      new Set(['row-text-off-line']),
    ),
  ).toEqual([removed, wrongProfile, retiredRule]);
});
