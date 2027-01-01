import {
  principalFromJwtClaims,
  type OperationHandlerAuthenticate,
  type Principal,
} from '@lostgradient/backchannel';
import { createApiKeys } from '@lostgradient/credentials/api-keys';
import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';
import { createApiKeyManagementHandler, type ApiKeyManagementHost } from './backchannel.ts';

const workspaceId = 'A';
type Answer = {
  result?: { id: string; secret: string; keys: { id: string }[]; targets: unknown[] };
  error?: { code: number; message: string; data: { weftCode: string } };
};

const signedIn: OperationHandlerAuthenticate = async () => ({
  method: 'jwt',
  principal: {
    ...principalFromJwtClaims({ sub: 'manager' }),
    workspace: {
      version: 1,
      workspaceId,
      actorId: 'manager',
      actorKind: 'user',
      owner: 'owner',
      membershipRevision: '1',
      capabilities: ['workspace:use', 'workspace:manage'],
    },
  },
});

/** The settings route over the real key service, with these parts of the host's policy replaced. */
function settings(
  storage: MemoryStorage,
  host: Partial<ApiKeyManagementHost> = {},
  mayManage: (action: string, subject: string) => boolean = () => true,
  now: () => number = Date.now,
  authenticateSession: OperationHandlerAuthenticate = signedIn,
) {
  const keys = createApiKeys<Principal>({
    storage,
    now,
    authorizeManagement: async (_actor, { action, subject }) => mayManage(action, subject),
    resolveAuthority: async (identity) => ({ ...identity, scopes: ['read', 'write'] }),
  });
  const handler = createApiKeyManagementHandler({
    host: {
      keys,
      currentManager: async () => true,
      targets: async () => [{ subject: 'mine', label: 'My workshop', scopes: ['read'] }],
      allowedActions: async () => ['rotate', 'revoke'],
      overlapCutoff: () => Date.now() + 60_000,
      ...host,
    },
    authenticateSession,
    publicOrigin: 'https://app.test',
    guardWrite: async () => true,
  });
  const call = async (method: string, params: object) => {
    const response = await handler(
      new Request('https://app.test/key-admin/jsonrpc', {
        method: 'POST',
        headers: { origin: 'https://app.test', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: `api.keys.${method}`, params }),
      }),
    );
    return (await response.json()) as Answer;
  };
  return { call, keys };
}

const input = { label: 'sync', subject: 'mine', scopes: ['read'] };
const stored = async (storage: MemoryStorage) => {
  const entries = await Array.fromAsync(storage.scan('api-keys:'));
  return JSON.stringify(entries.map(([key, value]) => [key, [...value]]));
};

describe('a management call the caller may not make', () => {
  it('answers Forbidden, whoever refuses it', async () => {
    using storage = new MemoryStorage();
    const open = settings(storage);
    const issued = await open.call('issue', input);
    const { id } = issued.result!;
    const before = await stored(storage);
    let checks = 0;
    const lostMidway = async () => ++checks % 2 === 1;
    const refusals: [string, ReturnType<typeof settings>, [string, object][]][] = [
      [
        'the manager check',
        settings(storage, { currentManager: async () => false }),
        [
          ['list', {}],
          ['issue', input],
          ['rotate', { id }],
          ['revoke', { id }],
        ],
      ],
      [
        'the manager check, by throwing',
        settings(storage, {
          currentManager: async () => {
            throw new Error('Forbidden');
          },
        }),
        [
          ['list', {}],
          ['issue', input],
          ['rotate', { id }],
          ['revoke', { id }],
        ],
      ],
      [
        'the manager check, once the call has begun',
        settings(storage, { currentManager: lostMidway }),
        [
          ['list', {}],
          ['issue', input],
          ['rotate', { id }],
          ['revoke', { id }],
        ],
      ],
      [
        'the key service',
        settings(storage, {}, () => false),
        [
          ['list', {}],
          ['issue', input],
          ['rotate', { id }],
          ['revoke', { id }],
        ],
      ],
      [
        'the key service, for the change alone',
        settings(storage, {}, (action) => action === 'list'),
        [
          ['issue', input],
          ['rotate', { id }],
          ['revoke', { id }],
        ],
      ],
      [
        'the row actions',
        settings(storage, { allowedActions: async () => [] }),
        [
          ['rotate', { id }],
          ['revoke', { id }],
        ],
      ],
      [
        'the targets',
        open,
        [
          ['issue', { ...input, subject: 'theirs' }],
          ['issue', { ...input, scopes: ['write'] }],
        ],
      ],
    ];
    const answers: [string, string, string | undefined][] = [];
    for (const [refuser, host, calls] of refusals)
      for (const [method, params] of calls) {
        const { error } = await host.call(method, params);
        answers.push([refuser, method, error?.data.weftCode]);
      }
    expect(answers.filter(([, , code]) => code !== 'Forbidden')).toEqual([]);
    expect(answers).toHaveLength(23);
    expect(await stored(storage)).toBe(before);
  });

  it('answers alike for a key of another target and for a key that never was', async () => {
    using storage = new MemoryStorage();
    const { call, keys } = settings(storage);
    const theirs = await keys.issue(
      { ...principalFromJwtClaims({ sub: 'other' }) },
      { label: 'theirs', workspaceId, subject: 'theirs', scopes: ['read'] },
    );
    for (const method of ['rotate', 'revoke']) {
      const other = await call(method, { id: theirs.id });
      const never = await call(method, { id: '0'.repeat(64) });
      expect(other.error?.data.weftCode).toBe('Forbidden');
      expect(other).toEqual(never);
      expect(JSON.stringify(other)).not.toContain('theirs');
    }
    const unmanaged = await call('issue', { ...input, subject: 'theirs' });
    const unknown = await call('issue', { ...input, subject: 'nobody' });
    expect(unmanaged).toEqual(unknown);
    const list = await call('list', {});
    expect(JSON.stringify(list)).not.toContain('theirs');
  });
});

it('refuses a key without a scope and stores nothing', async () => {
  using storage = new MemoryStorage();
  const { call } = settings(storage);
  const { error, result } = await call('issue', { ...input, scopes: [] });
  expect(result).toBeUndefined();
  expect(error?.data.weftCode).toBe('InvalidParams');
  expect(JSON.parse(await stored(storage))).toEqual([]);
});

it('answers Unauthorized to a caller who is not signed in, or what the host answers', async () => {
  using storage = new MemoryStorage();
  const as = (authenticate: OperationHandlerAuthenticate) =>
    settings(storage, {}, undefined, undefined, authenticate);
  const nobody = as(async () => ({ method: 'public' }));
  for (const [method, params] of [
    ['list', {}],
    ['issue', input],
    ['rotate', { id: 'any' }],
    ['revoke', { id: 'any' }],
  ] as const) {
    const { error } = await nobody.call(method, params);
    expect(error?.data.weftCode).toBe('Unauthorized');
  }
  const own = as(async () => Response.json({ sign: 'in' }, { status: 401 }));
  expect(await own.call('list', {})).toEqual({ sign: 'in' } as Answer);
});

it('leaves a manager check that breaks as a failure, not a refusal', async () => {
  using storage = new MemoryStorage();
  const { call } = settings(storage, {
    currentManager: async () => {
      throw new Error('The membership store is down');
    },
  });
  const { error } = await call('list', {});
  expect(error?.data.weftCode).toBe('EngineFailure');
  expect(JSON.stringify(error)).not.toContain('membership');
});

it('refuses an expiry that no date can hold and stores nothing', async () => {
  using storage = new MemoryStorage();
  const { call } = settings(storage);
  for (const expiresAt of [1e20, 8.64e15 + 1]) {
    const { error } = await call('issue', { ...input, expiresAt });
    expect(error?.data.weftCode).toBe('InvalidParams');
  }
  expect(JSON.parse(await stored(storage))).toEqual([]);
  const { result } = await call('issue', { ...input, expiresAt: 8.64e15 });
  expect(result?.id).toBeString();
});

it('leaves out a target without a subject', async () => {
  using storage = new MemoryStorage();
  const mine = { subject: 'mine', label: 'My workshop', scopes: ['read'] };
  const { call } = settings(storage, {
    targets: async () => [{ subject: '', label: 'Nothing', scopes: ['read'] }, mine],
  });
  const { result } = await call('list', {});
  expect(result?.targets).toEqual([mine]);
});

it('stores each scope once, and lists each target and its scopes once', async () => {
  using storage = new MemoryStorage();
  const { call } = settings(storage, {
    targets: async () => [
      { subject: 'mine', label: 'My workshop', scopes: ['read', 'read'] },
      { subject: 'mine', label: 'My workshop again', scopes: ['read'] },
    ],
  });
  const issued = await call('issue', { ...input, scopes: ['read', 'read'] });
  const { result } = await call('list', {});
  expect(result?.keys).toMatchObject([{ id: issued.result!.id, scopes: ['read'] }]);
  expect(result?.targets).toEqual([{ subject: 'mine', label: 'My workshop', scopes: ['read'] }]);
});

it('answers Conflict to a rotation of a key that was rotated before or no longer works', async () => {
  using storage = new MemoryStorage();
  let clock = Date.now();
  const { call } = settings(
    storage,
    { overlapCutoff: () => clock + 60_000 },
    undefined,
    () => clock,
  );
  const issue = async (values: object = {}) => {
    const { result } = await call('issue', { ...input, ...values });
    return result!.id;
  };
  const [rotated, revoked, expired] = [
    await issue(),
    await issue(),
    await issue({ expiresAt: clock + 1_000 }),
  ];
  await call('rotate', { id: rotated });
  await call('revoke', { id: revoked });
  clock += 2_000;
  const before = await stored(storage);
  for (const id of [rotated, revoked, expired]) {
    const { error } = await call('rotate', { id });
    expect(error?.data.weftCode).toBe('Conflict');
  }
  const refusing = settings(storage, {}, (action) => action !== 'rotate');
  const { error } = await refusing.call('rotate', { id: revoked });
  expect(error?.data.weftCode).toBe('Forbidden');
  expect(await stored(storage)).toBe(before);
});

it('lists the label a host gives a target, and only what it declares', async () => {
  using storage = new MemoryStorage();
  const extra = { subject: 'plain', scopes: ['read'], internal: 'not for the page' };
  const { call } = settings(storage, {
    targets: async () => [{ subject: 'mine', label: 'My workshop', scopes: ['read'] }, extra],
  });
  const { result } = await call('list', {});
  expect(result?.targets).toEqual([
    { subject: 'mine', label: 'My workshop', scopes: ['read'] },
    { subject: 'plain', scopes: ['read'] },
  ]);
});
