/** The passkey cases over SQLite in Bun, with the types, the exports and the options. */
import { MemoryStorage, type Storage } from '@lostgradient/storage';
import { expect, expectTypeOf, test } from 'bun:test';

import { createWorld, ORIGIN } from './fixtures/passkey-world.test-support.ts';
import { describePasskeyContract } from './fixtures/passkeys.test-support.ts';
import { failureOf } from './fixtures/sql.test-support.ts';
import { sqliteBinding } from './fixtures/sqlite-binding.test-support.ts';
import type { PasskeyRoute, Passkeys, PasskeysOptions, PasskeySummary } from './passkeys.ts';
import * as api from './passkeys.ts';
import { d1Database } from './sql/d1.ts';

const open = async () => ({
  database: d1Database(sqliteBinding()),
  storage: new MemoryStorage(),
});

describePasskeyContract('SQLite', open);

test('AC10: a listed passkey has exactly the fields of PasskeySummary', () => {
  type Listed = Awaited<ReturnType<Passkeys['listPasskeys']>>[number];
  expectTypeOf<Listed>().toEqualTypeOf<PasskeySummary>();
  expectTypeOf<PasskeySummary>().toEqualTypeOf<{
    id: string;
    name: string;
    synced: boolean;
    authenticatorId: string;
    createdAt: string;
    lastUsedAt: string;
  }>();
});

test('AC15: the entry exports exactly the published names', () => {
  expect(Object.keys(api).toSorted()).toEqual([
    'addWayIn',
    'migrations',
    'passkeys',
    'removeWayIn',
    'startVerifiedSession',
  ]);
});

test('AC15: the service has a handler for every route and every function', () => {
  expectTypeOf<keyof Passkeys>().toEqualTypeOf<
    | 'handlers'
    | 'listPasskeys'
    | 'addPasskey'
    | 'removePasskey'
    | 'deleteAll'
    | 'makeRecoveryCode'
    | 'recoveryCodeStatus'
    | 'createInvite'
    | 'revokeInvite'
    | 'purge'
  >();
  expectTypeOf<PasskeyRoute>().toEqualTypeOf<
    | '/passkey/options'
    | '/passkey/verify'
    | '/passkey/join/options'
    | '/passkey/join/verify'
    | '/passkey/add/options'
    | '/passkey/add/verify'
    | '/passkeys/remove'
    | '/recovery'
  >();
  expectTypeOf<Passkeys['handlers'][PasskeyRoute]>().toEqualTypeOf<
    (request: Request) => Promise<Response>
  >();
  expectTypeOf<Parameters<typeof api.migrations>>().toEqualTypeOf<
    [dialect: 'sqlite' | 'postgres']
  >();
});

test('AC14: the browser entry imports no server module', async () => {
  const inputs = async (entry: string) => {
    const result = await Bun.build({
      entrypoints: [new URL(entry, import.meta.url).pathname],
      target: 'browser',
      metafile: true,
    });
    return Object.keys(result.metafile!.inputs).map((path) => path.split('/').at(-1));
  };
  expect(await inputs('./browser.ts')).toEqual(['browser.ts']);
  expect(await inputs('./passkeys.ts')).toContain('sessions.ts');
});

test('options that cannot work are refused when the service is made', async () => {
  const world = await createWorld(open);
  const make = (change: Partial<PasskeysOptions>) => () =>
    api.passkeys({
      database: world.database,
      storage: world.storage,
      sessions: world.sessions,
      origin: ORIGIN,
      relyingParty: { id: 'app.example', name: 'App' },
      passkeyName: () => 'Passkey',
      ...change,
    });
  for (const id of ['', 'other.example', 'pp.example', 'login.app.example'])
    expect(make({ relyingParty: { id, name: 'App' } })).toThrow(TypeError);
  expect(make({ origin: 'https://login.app.example' })).not.toThrow();
  expect(make({ relyingParty: { id: 'app.example', name: '' } })).toThrow(TypeError);
  expect(make({ origin: `${ORIGIN}/path` })).toThrow(TypeError);
  const eventual = Object.assign(Object.create(world.storage) as Storage, {
    capabilities: () => ({
      ...world.storage.capabilities(),
      readAfterWrite: 'eventual' as const,
    }),
  });
  expect(make({ storage: eventual })).toThrow(TypeError);
  const wayIn = { kind: 'email', id: 'a', label: 'a' } as const;
  expect(await failureOf(api.addWayIn(eventual, 'person', wayIn))).toBeInstanceOf(TypeError);
  expect(() => api.migrations('mysql' as 'sqlite')).toThrow(TypeError);
});

test('a way in is copied before the first wait, and a malformed one is refused', async () => {
  const world = await createWorld(open);
  const wayIn = { kind: 'email' as const, id: 'ada', label: 'Ada' };
  const adding = api.addWayIn(world.storage, 'person', wayIn);
  Object.assign(wayIn, { id: 'changed', label: 'changed' });
  expect(await adding).toBe(true);
  expect(await world.waysIn()).toEqual([
    { kind: 'email', id: 'ada', label: 'Ada', removed: false },
  ]);
  for (const wrong of [{ kind: 'sms' }, { id: '' }, { label: 7 }])
    expect(
      await failureOf(api.addWayIn(world.storage, 'person', { ...wayIn, ...wrong } as api.WayIn)),
    ).toBeInstanceOf(TypeError);
});
