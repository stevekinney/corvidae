import { principalFromJwtClaims, type Principal } from '@lostgradient/backchannel';
import { createApiKeys } from '@lostgradient/credentials/api-keys';
import { MemoryStorage } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';
import { createApiKeyManagementHandler, type ApiKeyManagementHost } from './backchannel.ts';

const workspaceId = 'A';
type Answer = {
  result?: { id: string; secret: string; keys: { id: string }[]; targets: unknown[] };
  error?: { code: number; message: string; data: { weftCode: string } };
};

/** The settings route over the real key service, with these parts of the host's policy replaced. */
function settings(
  storage: MemoryStorage,
  host: Partial<ApiKeyManagementHost> = {},
  mayManage: (action: string, subject: string) => boolean = () => true,
) {
  const keys = createApiKeys<Principal>({
    storage,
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
    authenticateSession: async () => ({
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
    }),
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
    expect(answers).toHaveLength(19);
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
