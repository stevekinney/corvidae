import { describe, expect, it } from 'bun:test';
import {
  endsAt,
  isFault,
  keyState,
  nextEnd,
  orderKeys,
  scopeParts,
  targetNames,
  type ListedKey,
} from './key-presentation.ts';

const now = 1_000;
const key = (values: Partial<ListedKey> = {}): ListedKey => ({
  id: 'id',
  label: 'sync',
  subject: 'service',
  workspaceId: 'A',
  scopes: ['read'],
  actions: [],
  ...values,
});

describe('the state of a key', () => {
  it.each([
    ['Active', {}],
    ['Active', { expiresAt: now + 1 }],
    ['Expired', { expiresAt: now }],
    ['Retiring', { retiresAt: now + 1 }],
    ['Retiring', { retiresAt: now + 1, expiresAt: now + 5 }],
    ['Expired', { retiresAt: now }],
    ['Expired', { retiresAt: now + 5, expiresAt: now }],
    ['Revoked', { revokedAt: now - 1 }],
    ['Revoked', { revokedAt: now - 1, expiresAt: now - 5, retiresAt: now + 5 }],
  ] as const)('is %s for %j', (state, values) => {
    expect(keyState(key(values), now)).toBe(state);
  });

  it('ends at the expiry or the rotation, whichever is first', () => {
    expect(endsAt(key())).toBeUndefined();
    expect(endsAt(key({ expiresAt: 7 }))).toBe(7);
    expect(endsAt(key({ retiresAt: 9 }))).toBe(9);
    expect(endsAt(key({ expiresAt: 7, retiresAt: 9 }))).toBe(7);
    expect(endsAt(key({ expiresAt: 9, retiresAt: 7 }))).toBe(7);
  });

  it('next changes when the first key that still works ends', () => {
    expect(
      nextEnd(
        [
          key({ expiresAt: now - 1 }),
          key({ expiresAt: now + 1, revokedAt: 1 }),
          key({ expiresAt: now + 9 }),
          key({ retiresAt: now + 4 }),
        ],
        now,
      ),
    ).toBe(now + 4);
    expect(nextEnd([key(), key({ expiresAt: now })], now)).toBeUndefined();
  });
});

it('puts the keys that still work first, each part by name', () => {
  const ordered = orderKeys(
    [
      key({ label: 'beta', revokedAt: 1 }),
      key({ label: 'delta' }),
      key({ label: 'alpha', expiresAt: 1 }),
      key({ label: 'charlie', retiresAt: now + 1 }),
    ],
    now,
  );
  expect(ordered.map((entry) => entry.label)).toEqual(['charlie', 'delta', 'alpha', 'beta']);
});

it('names a target by its label, and adds the subject where two share one', () => {
  const names = targetNames([
    { subject: 'one', label: 'Workshop', scopes: [] },
    { subject: 'two', label: 'Workshop', scopes: [] },
    { subject: 'three', label: 'Depot', scopes: [] },
    { subject: 'four', scopes: [] },
    { subject: 'five', label: '', scopes: [] },
  ]);
  expect([...names.values()]).toEqual([
    'Workshop (one)',
    'Workshop (two)',
    'Depot',
    'four',
    'five',
  ]);
});

it('tells apart every two targets that would read the same', () => {
  const names = targetNames([
    { subject: 'one', label: 'Workshop ', scopes: [] },
    { subject: 'two', label: 'Workshop', scopes: [] },
    { subject: 'three', label: 'North  depot', scopes: [] },
    { subject: 'four', label: 'North depot', scopes: [] },
    { subject: 'five', label: 'six', scopes: [] },
    { subject: 'six', scopes: [] },
    { subject: 'seven', label: '   ', scopes: [] },
  ]);
  expect([...names.values()]).toEqual([
    'Workshop (one)',
    'Workshop (two)',
    'North depot (three)',
    'North depot (four)',
    'six (five)',
    'six',
    'seven',
  ]);
});

it('divides a permission after its separators, and loses no letter', () => {
  expect(scopeParts('reservations:administer')).toEqual(['reservations:', 'administer']);
  expect(scopeParts('bureau.assets:read_all')).toEqual(['bureau.', 'assets:', 'read_', 'all']);
  expect(scopeParts('read')).toEqual(['read']);
  for (const scope of ['', ':', '::a', 'a::b', 'https://app.test/read'])
    expect(scopeParts(scope).join('')).toBe(scope);
});

it('reads a fault through the errors that wrap it, and nothing else as one', () => {
  const refusal = Object.assign(new Error('Forbidden'), { data: { weftCode: 'Forbidden' } });
  expect(isFault(refusal, 'Forbidden')).toBe(true);
  expect(isFault(refusal, 'Conflict')).toBe(false);
  expect(isFault(new Error('unknown', { cause: refusal }), 'Forbidden')).toBe(true);
  expect(isFault(new Error('Forbidden'), 'Forbidden')).toBe(false);
  expect(isFault({ data: { weftCode: 'EngineFailure' } }, 'Forbidden')).toBe(false);
  expect(isFault(null, 'Forbidden')).toBe(false);
  const circular: { cause?: unknown } = {};
  circular.cause = circular;
  expect(isFault(circular, 'Forbidden')).toBe(false);
});
