import { describe, expect, it } from 'bun:test';
import { parseDiscoveryResponse } from './index.ts';

const now = 1_000;
const valid = { models: [{ id: 'model-1', capabilities: ['chat'] }], health: 'healthy' };

function issuesOf(input: unknown): readonly string[] {
  const result = parseDiscoveryResponse(input, now);
  if (result.ok) throw new Error('expected a rejection');
  return result.issues.map((issue) => `${issue.code}:${issue.path}`);
}

describe('parseDiscoveryResponse', () => {
  it('accepts a response with no quota and reports no quota', () => {
    const result = parseDiscoveryResponse(valid, now);
    expect(result).toEqual({
      ok: true,
      value: { models: [{ id: 'model-1', capabilities: ['chat'] }], health: 'healthy' },
    });
  });

  it('keeps only the quota fields the provider supplied', () => {
    const result = parseDiscoveryResponse({ ...valid, quota: { remaining: 0 } }, now);
    expect(result.ok && result.value.quota).toEqual({ remaining: 0 });
  });

  it('defaults a model without capabilities to none', () => {
    const result = parseDiscoveryResponse({ models: [{ id: 'm' }], health: 'degraded' }, now);
    expect(result.ok && result.value.models).toEqual([{ id: 'm', capabilities: [] }]);
  });

  it.each([
    ['null', null, ['not-an-object:*']],
    ['an array', [], ['not-an-object:*']],
    ['a string', 'models', ['not-an-object:*']],
    ['an empty object (truncated)', {}, ['missing-field:models', 'missing-field:health']],
    ['no health (truncated)', { models: [] }, ['missing-field:health']],
    ['no models (truncated)', { health: 'healthy' }, ['missing-field:models']],
    ['models that are not a list', { ...valid, models: {} }, ['invalid-value:models']],
    [
      'a model that is not an object (cut off)',
      { ...valid, models: [null] },
      ['not-an-object:models[0]'],
    ],
    ['a model without an id', { ...valid, models: [{}] }, ['missing-field:models[0].id']],
    [
      'a model with an empty id',
      { ...valid, models: [{ id: '' }] },
      ['invalid-value:models[0].id'],
    ],
    ['a numeric model id', { ...valid, models: [{ id: 7 }] }, ['invalid-value:models[0].id']],
    [
      'a model with an unknown field',
      { ...valid, models: [{ id: 'm', free: true }] },
      ['unknown-field:models[0].*'],
    ],
    [
      'capabilities that are not strings',
      { ...valid, models: [{ id: 'm', capabilities: [1] }] },
      ['invalid-value:models[0].capabilities'],
    ],
    [
      'duplicated capabilities',
      { ...valid, models: [{ id: 'm', capabilities: ['a', 'a'] }] },
      ['contradictory-value:models[0].capabilities'],
    ],
    [
      'a duplicated model id',
      { ...valid, models: [{ id: 'm' }, { id: 'm' }] },
      ['contradictory-value:models[1].id'],
    ],
    ['an unknown health status', { ...valid, health: 'great' }, ['invalid-value:health']],
    ['a numeric health status', { ...valid, health: 1 }, ['invalid-value:health']],
    ['an unknown top-level field', { ...valid, balance: 'unlimited' }, ['unknown-field:*']],
    ['a null quota', { ...valid, quota: null }, ['not-an-object:quota']],
    ['an empty quota', { ...valid, quota: {} }, ['missing-field:quota.remaining']],
    [
      'an unlimited flag in the quota',
      { ...valid, quota: { remaining: 1, unlimited: true } },
      ['unknown-field:quota.*'],
    ],
    [
      'a dollar estimate in the quota',
      { ...valid, quota: { remaining: 1, estimatedDollars: 3 } },
      ['unknown-field:quota.*'],
    ],
    [
      'a negative balance',
      { ...valid, quota: { remaining: -1 } },
      ['invalid-value:quota.remaining'],
    ],
    [
      'a string balance',
      { ...valid, quota: { remaining: '5' } },
      ['invalid-value:quota.remaining'],
    ],
    [
      'a balance that is not finite',
      { ...valid, quota: { remaining: Number.POSITIVE_INFINITY } },
      ['invalid-value:quota.remaining'],
    ],
    [
      'a NaN balance',
      { ...valid, quota: { remaining: Number.NaN } },
      ['invalid-value:quota.remaining'],
    ],
    [
      'a balance above its own limit',
      { ...valid, quota: { remaining: 5, limit: 4 } },
      ['contradictory-value:quota.remaining'],
    ],
    [
      'an observation from the future',
      { ...valid, quota: { remaining: 1, observedAt: now + 1 } },
      ['contradictory-value:quota.observedAt'],
    ],
    [
      'an empty unit',
      { ...valid, quota: { remaining: 1, unit: '' } },
      ['invalid-value:quota.unit'],
    ],
    [
      'a non-numeric reset time',
      { ...valid, quota: { remaining: 1, resetsAt: 'soon' } },
      ['invalid-value:quota.resetsAt'],
    ],
  ])('rejects %s', (_name, input, expected) => {
    expect(issuesOf(input)).toEqual(expected);
  });

  it('rejects a raw secret anywhere without echoing it', () => {
    const secret = 'sk-test-throwaway-0123456789';
    const inputs = [
      { ...valid, models: [{ id: secret }] },
      { ...valid, models: [{ id: 'm', capabilities: [`Bearer ${secret}`] }] },
      { ...valid, quota: { remaining: 1, source: secret } },
      { ...valid, extra: secret },
    ];
    for (const input of inputs) {
      const result = parseDiscoveryResponse(input, now);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('0123456789');
    }
  });

  it('reads own properties only, so an inherited field never counts', () => {
    const inherited = Object.create(valid) as Record<string, unknown>;
    expect(issuesOf(inherited)).toEqual(['missing-field:models', 'missing-field:health']);
    const model = Object.create({ id: 'inherited' }) as Record<string, unknown>;
    expect(issuesOf({ ...valid, models: [model] })).toEqual(['missing-field:models[0].id']);
    const quota = Object.create({ remaining: 9 }) as Record<string, unknown>;
    expect(issuesOf({ ...valid, quota })).toEqual(['missing-field:quota.remaining']);
  });

  it('treats a sparse model list as a cut-off entry', () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(issuesOf({ ...valid, models: [, { id: 'm' }] })).toEqual(['not-an-object:models[0]']);
  });
});
