/**
 * Contradictions a host cannot write. These are compile-time checks: `bun run typecheck` fails when
 * a line marked as an error compiles.
 */

import { expect, test } from 'bun:test';

import type { UsageBreakdownProps, UsageRecord } from './usage-breakdown.types.ts';

const usage = { billing: 'api-key', runtime: 'hosted' } as const satisfies UsageRecord;
const amount = { quality: 'provider-reported', value: '1', currency: 'USD' } as const;

export const allowed: (UsageRecord | UsageBreakdownProps)[] = [
  { billing: 'plan', runtime: 'local', charge: { kind: 'covered-by-plan' } },
  { billing: 'none', runtime: 'local' },
  { label: 'Usage', status: 'loading' },
  { label: 'Usage', status: 'failed', usage },
  { label: 'Usage', status: 'delayed', usage },
];

export const refused: (UsageRecord | UsageBreakdownProps)[] = [
  // @ts-expect-error nothing has arrived, so there are no figures
  { label: 'Usage', status: 'loading', usage },
  // @ts-expect-error nothing was recorded, so there are no figures
  { label: 'Usage', status: 'empty', usage },
  // @ts-expect-error a local model is charged nothing
  { billing: 'none', runtime: 'local', charge: { kind: 'unpriced' } },
  // @ts-expect-error only a plan covers a call
  { billing: 'api-key', runtime: 'local', charge: { kind: 'covered-by-plan' } },
  // @ts-expect-error a charge is never an estimate
  {
    billing: 'platform',
    runtime: 'hosted',
    charge: { kind: 'charged', amounts: [{ ...amount, quality: 'estimated' }] },
  },
  // @ts-expect-error a modeled price is always an estimate
  { billing: 'platform', runtime: 'hosted', modeledRetailValues: [amount] },
  // @ts-expect-error an unknown value has no number
  {
    billing: 'plan',
    runtime: 'local',
    tokens: { input: { quality: 'unknown', value: '1' }, output: { quality: 'unknown' } },
  },
];

test('the refused records are still values, so plain JavaScript can pass them', () => {
  expect(refused.length).toBeGreaterThan(allowed.length);
});
