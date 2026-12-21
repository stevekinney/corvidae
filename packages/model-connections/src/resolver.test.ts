import { describe, expect, it } from 'bun:test';
import {
  createModelConnectionResolver,
  modelConnectionFields,
  type AuthoritySnapshot,
  type ModelConnection,
  type ModelConnectionField,
  type RefusalReason,
  type ResolutionRequest,
} from './index.ts';
import {
  createCountingCredentialReader,
  createFakeAuthority,
  exampleConnection,
} from './testing.ts';

const secret = 'sk-test-throwaway-0123456789';

const request: ResolutionRequest = {
  principal: 'user-1',
  workspace: 'workspace-1',
  operation: 'model.invoke',
  deployment: 'hosted-eu',
};

type Partial_ = { memberOfWorkspace: boolean; grantedOrganizations: string[]; revision: number };

/** The host's canonical record for a connection, with the dynamic parts overridden. */
function full(
  connection: ModelConnection,
  dynamic: Partial_,
  canonical: Partial<ModelConnection> = {},
): AuthoritySnapshot {
  return {
    memberOfWorkspace: dynamic.memberOfWorkspace,
    grantedOrganizations: dynamic.grantedOrganizations,
    connection: { ...connection, revision: dynamic.revision, ...canonical },
  };
}

function setup(
  connection: ModelConnection,
  snapshot: Partial_ | null,
  canonical: Partial<ModelConnection> = {},
) {
  const authority = createFakeAuthority({
    [connection.id]: snapshot === null ? null : full(connection, snapshot, canonical),
  });
  const credentials = createCountingCredentialReader({ [connection.reference ?? 'none']: secret });
  const resolver = createModelConnectionResolver({
    authority: authority.port,
    readCredential: credentials.readCredential,
  });
  return { authority, credentials, resolver };
}

const current = { memberOfWorkspace: true, grantedOrganizations: [] as string[], revision: 3 };

describe('model connection resolution', () => {
  const grantedRows: Array<[string, Partial<ModelConnection>, typeof current]> = [
    [
      'a known principal with an api key',
      { owner: 'user', ownerId: 'user-1', auth: 'api-key', billing: 'api-key' },
      current,
    ],
    [
      'a known principal on a plan',
      { owner: 'user', ownerId: 'user-1', auth: 'plan', billing: 'plan' },
      current,
    ],
    [
      'an explicitly granted organization with platform billing',
      {
        owner: 'organization',
        ownerId: 'organization-9',
        auth: 'workload-identity',
        billing: 'platform',
      },
      { ...current, grantedOrganizations: ['organization-9'] },
    ],
    [
      'the installation of the workspace',
      { owner: 'installation', ownerId: 'workspace-1', auth: 'api-key', billing: 'api-key' },
      current,
    ],
  ];

  for (const [name, overrides, snapshot] of grantedRows) {
    it(`grants ${name} with its billing source and mode`, async () => {
      const connection = exampleConnection({
        revision: 3,
        workspace: 'workspace-1',
        audience: 'hosted-eu',
        runtime: 'hosted',
        ...overrides,
      });
      const { credentials, resolver } = setup(connection, snapshot);
      const result = await resolver.resolve(connection, request);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.handle.billing).toBe(connection.billing);
      expect(result.handle.mode).toBe(connection.auth);
      expect(result.handle.reveal()).toBe(secret);
      expect(credentials.reads).toEqual([connection.reference ?? '']);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(JSON.stringify(result.handle)).not.toContain(secret);
    });
  }

  it('reads no credential for a credential-free local connection', async () => {
    const connection = exampleConnection({
      revision: 3,
      owner: 'user',
      ownerId: 'user-1',
      runtime: 'local',
      auth: 'none',
      billing: 'none',
      reference: undefined,
      audience: 'hosted-eu',
    });
    const { credentials, resolver } = setup(connection, current);
    const result = await resolver.resolve(connection, request);
    expect(result.ok && result.handle.reveal()).toBeUndefined();
    expect(credentials.reads).toEqual([]);
  });

  const base = () =>
    exampleConnection({
      revision: 3,
      owner: 'user',
      ownerId: 'user-1',
      audience: 'hosted-eu',
      workspace: 'workspace-1',
    });

  const refusalRows: Array<
    [string, RefusalReason, ModelConnection, typeof current | null, Partial<ResolutionRequest>]
  > = [
    ['a foreign workspace', 'foreign-workspace', base(), current, { workspace: 'workspace-2' }],
    ['a removed member', 'not-a-member', base(), { ...current, memberOfWorkspace: false }, {}],
    ['an unknown connection', 'unknown-connection', base(), null, {}],
    ['a mismatched audience', 'audience-mismatch', base(), current, { deployment: 'hosted-us' }],
    ['a stale revision', 'stale-revision', base(), { ...current, revision: 4 }, {}],
    [
      'an organization the principal was never granted',
      'not-granted',
      exampleConnection({
        revision: 3,
        owner: 'organization',
        ownerId: 'organization-9',
        audience: 'hosted-eu',
        workspace: 'workspace-1',
      }),
      current,
      {},
    ],
    [
      'another principal user connection',
      'not-granted',
      exampleConnection({
        revision: 3,
        owner: 'user',
        ownerId: 'user-2',
        audience: 'hosted-eu',
        workspace: 'workspace-1',
      }),
      current,
      {},
    ],
  ];

  for (const [name, reason, connection, snapshot, requestOverrides] of refusalRows) {
    it(`refuses ${name} with zero credential reads`, async () => {
      const { credentials, resolver } = setup(connection, snapshot);
      const result = await resolver.resolve(connection, { ...request, ...requestOverrides });
      expect(result).toEqual({ ok: false, reason });
      expect(credentials.reads).toEqual([]);
    });
  }

  it('consults authority on every use and never caches a decision', async () => {
    const connection = base();
    const { authority, resolver } = setup(connection, current);
    const first = await resolver.resolve(connection, request);
    expect(first.ok).toBe(true);
    authority.set(connection.id, full(connection, { ...current, memberOfWorkspace: false }));
    expect(await resolver.resolve(connection, request)).toEqual({
      ok: false,
      reason: 'not-a-member',
    });
  });

  it('fails closed, without leaking, when authority or the credential reader throws', async () => {
    const connection = base();
    const failing = createModelConnectionResolver({
      authority: {
        lookup: async () => {
          throw new Error(`boom ${secret}`);
        },
      },
      readCredential: async () => secret,
    });
    const refusal = await failing.resolve(connection, request);
    expect(refusal).toEqual({ ok: false, reason: 'authority-unavailable' });
    const authority = createFakeAuthority({ [connection.id]: full(connection, current) });
    const unreadable = createModelConnectionResolver({
      authority: authority.port,
      readCredential: async () => {
        throw new Error(`boom ${secret}`);
      },
    });
    const second = await unreadable.resolve(connection, request);
    expect(second).toEqual({ ok: false, reason: 'credential-unavailable' });
    expect(JSON.stringify([refusal, second])).not.toContain(secret);
  });

  it('refuses a missing credential reference and an unavailable credential', async () => {
    const withoutReference = exampleConnection({
      revision: 3,
      owner: 'user',
      ownerId: 'user-1',
      audience: 'hosted-eu',
      workspace: 'workspace-1',
      reference: undefined,
    });
    const first = setup(withoutReference, current);
    expect(await first.resolver.resolve(withoutReference, request)).toEqual({
      ok: false,
      reason: 'missing-reference',
    });
    const missing = createModelConnectionResolver({
      authority: createFakeAuthority({ [base().id]: full(base(), current) }).port,
      readCredential: async () => null,
    });
    expect(await missing.resolve(base(), request)).toEqual({
      ok: false,
      reason: 'credential-unavailable',
    });
  });

  it('discards a credential when authority is revoked while the read is in flight', async () => {
    const connection = base();
    const authority = createFakeAuthority({ [connection.id]: full(connection, current) });
    let releaseRead: (value: string) => void = () => {};
    let readStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const resolver = createModelConnectionResolver({
      authority: authority.port,
      readCredential: () => {
        readStarted();
        return new Promise<string>((resolve) => {
          releaseRead = resolve;
        });
      },
    });
    const pending = resolver.resolve(connection, request);
    await started;
    authority.set(connection.id, full(connection, { ...current, memberOfWorkspace: false }));
    releaseRead(secret);
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: 'not-a-member' });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('discards a credential when the revision moves while the read is in flight', async () => {
    const connection = base();
    const authority = createFakeAuthority({ [connection.id]: full(connection, current) });
    let releaseRead: (value: string) => void = () => {};
    let readStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const resolver = createModelConnectionResolver({
      authority: authority.port,
      readCredential: () => {
        readStarted();
        return new Promise<string>((resolve) => {
          releaseRead = resolve;
        });
      },
    });
    const pending = resolver.resolve(connection, request);
    await started;
    authority.set(connection.id, full(connection, { ...current, revision: 4 }));
    releaseRead(secret);
    expect(await pending).toEqual({ ok: false, reason: 'stale-revision' });
  });

  it('ignores a caller mutation mid-read, so the moved authority refuses on the original revision', async () => {
    const connection = { ...base(), revision: 1 } as {
      -readonly [K in keyof ModelConnection]: ModelConnection[K];
    };
    const authority = createFakeAuthority({
      [connection.id]: full(connection, { ...current, revision: 1 }),
    });
    let releaseRead: (value: string) => void = () => {};
    let readStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const resolver = createModelConnectionResolver({
      authority: authority.port,
      readCredential: () => {
        readStarted();
        return new Promise<string>((resolve) => {
          releaseRead = resolve;
        });
      },
    });
    const pending = resolver.resolve(connection, request);
    await started;
    connection.revision = 2;
    authority.set(connection.id, full(connection, { ...current, revision: 2 }));
    releaseRead(secret);
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: 'stale-revision' });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('resolves on the original values when only the caller mutates the connection mid-read', async () => {
    const connection = { ...base() } as {
      -readonly [K in keyof ModelConnection]: ModelConnection[K];
    };
    const authority = createFakeAuthority({ [connection.id]: full(connection, current) });
    let releaseRead: (value: string) => void = () => {};
    let readStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    const resolver = createModelConnectionResolver({
      authority: authority.port,
      readCredential: () => {
        readStarted();
        return new Promise<string>((resolve) => {
          releaseRead = resolve;
        });
      },
    });
    const pending = resolver.resolve(connection, request);
    await started;
    connection.billing = 'platform';
    connection.revision = 99;
    releaseRead(secret);
    const result = await pending;
    expect(result.ok && result.handle.billing).toBe('api-key');
  });

  // Every descriptor field, tampered in turn. The Record type makes a new field a compile error here.
  const tampered: Record<ModelConnectionField, unknown> = {
    version: 2,
    id: 'connection-other',
    workspace: 'workspace-2',
    owner: 'organization',
    ownerId: 'user-2',
    audience: 'hosted-us',
    runtime: 'customer-managed',
    auth: 'plan',
    billing: 'plan',
    purpose: 'agent-harness',
    reference: 'vault/someone-elses',
    revision: 4,
  };

  it('tampers a descriptor that covers every parser field', () => {
    expect(Object.keys(tampered).toSorted()).toEqual([...modelConnectionFields].toSorted());
    expect(Object.keys(exampleConnection()).toSorted()).toEqual(
      [...modelConnectionFields].toSorted(),
    );
  });

  for (const field of modelConnectionFields) {
    it(`refuses a tampered ${field} with zero credential reads`, async () => {
      const authoritative = base();
      const supplied = { ...authoritative, [field]: tampered[field] } as unknown as ModelConnection;
      const authority = createFakeAuthority({
        [authoritative.id]: full(authoritative, current),
        // A tampered id names a connection the host does not know.
        [supplied.id]: full(authoritative, current),
      });
      const credentials = createCountingCredentialReader({
        [authoritative.reference ?? 'none']: secret,
        'vault/someone-elses': 'sk-test-another-account-0123',
      });
      const resolver = createModelConnectionResolver({
        authority: authority.port,
        readCredential: credentials.readCredential,
      });
      // The request agrees with the rewritten workspace and audience, as a caller would arrange.
      const result = await resolver.resolve(supplied, {
        ...request,
        workspace: supplied.workspace,
        deployment: supplied.audience,
      });
      expect(result).toEqual({
        ok: false,
        reason: field === 'revision' ? 'stale-revision' : 'connection-mismatch',
      });
      expect(credentials.reads).toEqual([]);
    });
  }
});
