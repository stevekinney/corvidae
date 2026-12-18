import { describe, expect, test } from 'bun:test';

import {
  describeContexts,
  describeContextsByMode,
  distinctOutcome,
  distinctOutstanding,
  groupAcrossMotion,
} from './theme-check-grouping.ts';
import type { ReportRecord } from './theme-check-types.ts';
import type { ThemeContextId } from './theme-draft-types.ts';

function finding(context: ThemeContextId, overrides: Partial<ReportRecord> = {}): ReportRecord {
  return {
    id: `contrast:${context}`,
    ruleId: 'wcag-text-contrast',
    outcomeSet: 'wcag',
    outcome: 'fail',
    severity: 'accessibility-error',
    message: 'Accent label on the solid fill measures 2.279:1; 4.5:1 is required.',
    measured: 2.279,
    required: 4.5,
    unit: 'ratio',
    tokenPaths: ['accent.contrast', 'accent.solid'],
    cssProperties: [],
    pairingId: null,
    classification: null,
    stack: [],
    scenes: [],
    context,
    sourceRevision: 2,
    exceptions: [],
    untested: [],
    actions: [],
    ...overrides,
  };
}

describe('findings across motion settings', () => {
  test('the same finding in every motion setting of one color mode is one group', () => {
    const records = [
      finding('light/default'),
      finding('light/reduced'),
      finding('light/forced-reduced-motion'),
      finding('dark/default', { measured: 1.9, message: 'Dark measures 1.9:1.' }),
    ];
    const groups = groupAcrossMotion(records);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.record.id).toBe('contrast:light/default');
    expect(groups[0]!.contexts).toEqual([
      'light/default',
      'light/reduced',
      'light/forced-reduced-motion',
    ]);
    // Every motion setting is the usual case, so only the color mode is named (UX audit C5).
    expect(describeContexts(groups[0]!.contexts)).toBe('light mode');
    expect(describeContexts(groups[1]!.contexts)).toBe('dark mode, default motion');
    expect(distinctOutstanding(records)).toBe(2);
  });

  test('a light and a dark failure of the same tokens stay apart, and advisories are not counted', () => {
    const records = [
      finding('light/default'),
      finding('dark/default'),
      finding('dark/reduced', { severity: 'advisory', id: 'advice' }),
    ];
    expect(groupAcrossMotion(records)).toHaveLength(3);
    expect(distinctOutstanding(records)).toBe(2);
  });
});

describe('distinctOutcome', () => {
  test('counts a pass once across motion settings, as the findings are counted', () => {
    const pass = (context: ThemeContextId): ReportRecord =>
      finding(context, { severity: null, outcome: 'pass' });
    const records = [
      pass('light/default'),
      pass('light/reduced'),
      pass('light/forced-reduced-motion'),
      pass('dark/default'),
      finding('dark/reduced'),
    ];
    expect(distinctOutcome(records, 'pass')).toBe(2);
    expect(distinctOutcome(records, 'exempt')).toBe(0);
  });
});

describe('describeContextsByMode', () => {
  test('names each color mode with its own motions, so an uneven set is never overstated', () => {
    const contexts: ThemeContextId[] = [
      'light/default',
      'light/reduced',
      'light/forced-reduced-motion',
      'dark/reduced',
    ];
    // As one set, modes times motions would claim dark in every motion setting too.
    expect(describeContexts(contexts)).toBe('light and dark mode');
    expect(describeContextsByMode(contexts)).toBe('light mode; dark mode, reduced motion');
    expect(describeContextsByMode(['dark/default'])).toBe('dark mode, default motion');
  });
});
