/**
 * The two consumers' own conversions, which hosts copy: what a source leaves out stays left out or
 * unknown, and one missing figure does not take another with it.
 */

import { describe, expect, test } from 'bun:test';

import {
  fromLocalReply,
  type LocalReply,
} from '../../../browser/fixtures/usage-local-reply-adapter.ts';
import {
  fromLedgerMonth,
  type LedgerMonth,
} from '../../../browser/fixtures/usage-organization-ledger-adapter.ts';

const reply: LocalReply = {
  model: 'Example',
  inputTokens: '1',
  cachedTokens: '0',
  thinkingTokens: '0',
};
const window = { percentLeft: '38', resetsAt: 0 };

const month: LedgerMonth = {
  inputTokens: '1',
  outputTokens: '1',
  charges: [],
  budget: { name: 'Budget', currency: 'USD', spent: '1', cap: '2', mode: 'warn' },
};

describe('the local consumer', () => {
  test.each([
    ['neither', {}, undefined],
    ['the five-hour share alone', { allowance: window }, ['Five-hour allowance']],
    ['the weekly share alone', { weeklyAllowance: window }, ['Weekly allowance']],
    [
      'both',
      { allowance: window, weeklyAllowance: window },
      ['Five-hour allowance', 'Weekly allowance'],
    ],
  ])('reports %s', (_name, shares, labels) => {
    const { quotas } = fromLocalReply({ ...reply, ...shares });

    expect(quotas?.map((quota) => quota.label)).toEqual(labels);
  });

  test('says unknown when its source says nothing about enforcement', () => {
    const { quotas } = fromLocalReply({
      ...reply,
      allowance: window,
      weeklyAllowance: { ...window, enforcement: 'enforced' },
    });

    expect(quotas?.map((quota) => quota.enforcement)).toEqual(['unknown', 'enforced']);
  });
});

describe('the organization consumer', () => {
  const requestLimit = { used: '1', perMinute: '2', observedAt: 0 };
  const credits = { left: '1', granted: '2' };

  test.each([
    ['neither', {}, undefined],
    ['the request limit alone', { requestLimit }, ['Requests per minute']],
    ['the credits alone', { credits }, ['Provider credits']],
    ['both', { requestLimit, credits }, ['Requests per minute', 'Provider credits']],
  ])('reports %s', (_name, limits, labels) => {
    const { quotas } = fromLedgerMonth({ ...month, ...limits });

    expect(quotas?.map((quota) => quota.label)).toEqual(labels);
  });
});
