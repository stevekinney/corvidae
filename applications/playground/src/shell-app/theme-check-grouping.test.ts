import { describe, expect, test } from 'bun:test';

import {
  describeContexts,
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
  } as ReportRecord;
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
    expect(describeContexts(groups[0]!.contexts)).toBe('light mode, every motion setting');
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
