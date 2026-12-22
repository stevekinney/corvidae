import type { ContrastPairing } from '@lostgradient/cinder/tokens/runtime';
import { expect, test } from 'bun:test';

import { readersOf, searchForeground } from './theme-remediation.ts';

const pairing: ContrastPairing = {
  id: 'foreground',
  group: 'text',
  classification: 'text',
  scope: 'wcag',
  criterion: '1.4.3',
  foreground: '--foreground',
  background: '--background',
  description: 'Text on canvas',
};

test('searches candidate colors without recopying unrelated input properties', () => {
  let reads = 0;
  const properties = Object.freeze({
    '--foreground': 'oklch(0.57 0.01 245)',
    '--background': 'oklch(1 0 0)',
    get '--unrelated'() {
      reads += 1;
      return '1px';
    },
  });
  const result = searchForeground({
    property: '--foreground',
    properties,
    pairings: [pairing],
    findingPairingId: pairing.id,
    theme: 'light',
    gamut: 'srgb',
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  expect(result.results[0]?.status).toBe('pass');
  expect(result.candidate.l).toBeLessThan(0.57);
  // One scan discovers variable readers; one copy supplies all candidate measurements.
  expect(reads).toBe(2);
  expect(properties['--foreground']).toBe('oklch(0.57 0.01 245)');
  expect(properties['--background']).toBe('oklch(1 0 0)');
});

test('indexes variable readers once for reversed dependency chains and cycles', () => {
  let reads = 0;
  const properties = Object.freeze({
    '--last': 'var(--middle)',
    '--middle': 'var(--first)',
    '--first': 'var(--last)',
    get '--unrelated'() {
      reads += 1;
      return '1px';
    },
  });
  expect(readersOf(properties, '--first')).toEqual(new Set(['--first', '--middle', '--last']));
  expect(reads).toBe(1);
});
