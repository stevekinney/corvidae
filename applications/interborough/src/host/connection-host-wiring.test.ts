/**
 * COR-3235: the connection gate as `startHost` wires it. Members of one workspace sign in, run
 * agents on the plan and manage grants through the real host, over a plan endpoint that counts every
 * request. A host that stopped asking the gate, or asked it about the wrong member, fails here.
 */
import { describe, expect, test } from 'bun:test';

import { sharedWorkspace } from './connection-workspace.test-support.ts';

describe('a workspace with members', () => {
  test('the plan is its signer’s: others neither manage nor spend it without a grant', async () => {
    const workspace = await sharedWorkspace();
    const { call, operation, run, responses, signIn } = workspace;
    await signIn('admin');

    const answered = await operation('admin', 'list');
    const listed = answered.result as {
      connections: Array<{ id: string; ownership: string; access: string }>;
    };
    const plan = listed.connections.find((entry) => entry.ownership === 'personal')!;
    expect(plan.access).toBe('owner');
    const connectionId = plan.id;
    for (const actor of ['other-admin', 'bob']) {
      const seen = await operation(actor, 'list');
      expect(seen.text).not.toContain(plan.id);
      const got = await operation(actor, 'get', { connectionId });
      expect(got.fault).toBe('NotFound');
    }
    // The settings routes an administrator reaches are the holder's alone too.
    expect(await call('other-admin', 'POST', '/host/chatgpt/sign-in')).toMatchObject({
      status: 403,
    });
    // Read and signed out, another's plan answers as none does, and stays signed in.
    expect(await call('other-admin', 'DELETE', '/host/chatgpt')).toMatchObject({
      status: 200,
      text: '{"revocation":"already_invalid","clearedLocally":true}',
    });
    expect(await call('other-admin', 'GET', '/host/chatgpt')).toMatchObject({
      status: 200,
      text: '{"available":true,"pending":false,"signedIn":false,"models":[]}',
    });
    const held = await call('admin', 'GET', '/host/chatgpt');
    expect(held.text).toContain('"signedIn":true');
    // Codex asks outside any run, so in a shared workspace it is never handed the plan.
    const codex = await call('other-admin', 'GET', '/host/codex');
    expect(codex.status).toBe(200);
    expect(JSON.parse(codex.text)).not.toHaveProperty('billing');
    // Another administrator's reload asks the plan nothing.
    const asked = workspace.requests.length;
    expect(await call('other-admin', 'POST', '/host/providers/reload')).toMatchObject({
      status: 200,
    });
    expect(workspace.requests).toHaveLength(asked);

    await run('bob');
    await run('other-admin');
    expect(responses()).toBe(0);
    await run('admin');
    expect(responses()).toBe(1);

    const toBob = { connectionId, grantee: 'team:bob' };
    const made = await operation('admin', 'grants.create', { ...toBob, permissions: ['use'] });
    expect(made.fault, made.text).toBeUndefined();
    await run('bob');
    expect(responses()).toBe(2);
    await run('other-admin');
    expect(responses()).toBe(2);

    const refusedRevoke = await operation('bob', 'grants.revoke', toBob);
    expect(refusedRevoke.fault).toBe('Forbidden');
    const revoked = await operation('admin', 'grants.revoke', toBob);
    expect(revoked.result).toEqual({ revoked: true });
    await run('bob');
    expect(responses()).toBe(2);
    // Refusing a member spent nothing of the owner's selection.
    await run('admin');
    expect(responses()).toBe(3);

    // A disconnect ends the grants, and signing in again revives none.
    const read = await operation('admin', 'grants.list', { connectionId });
    const shared = await operation('admin', 'grants.create', {
      ...toBob,
      permissions: ['use'],
      expectedRevision: (read.result as { revision: number }).revision,
    });
    expect(shared.fault, shared.text).toBeUndefined();
    expect(await call('admin', 'DELETE', '/host/chatgpt')).toMatchObject({ status: 200 });
    await signIn('admin');
    const remaining = await operation('admin', 'grants.list', { connectionId });
    expect(remaining.result).toMatchObject({ grants: [] });
    await run('bob');
    expect(responses()).toBe(3);

    // A holder who leaves cannot spend it, and an administrator may then disconnect it.
    workspace.directory.delete('admin');
    const disconnected = await operation('other-admin', 'disconnect', { connectionId });
    expect(disconnected.result).toEqual({ disconnected: true });
  });

  test('a share asked again after its owner removed it gives nothing back', async () => {
    const workspace = await sharedWorkspace();
    const { operation, run, responses, signIn } = workspace;
    await signIn('admin');
    const answered = await operation('admin', 'list');
    const listed = answered.result as { connections: Array<{ id: string; kind: string }> };
    const connectionId = listed.connections.find((entry) => entry.kind === 'plan')!.id;
    const read = async () => {
      const grants = await operation('admin', 'grants.list', { connectionId });
      return grants.result as { grants: unknown[]; revision: number };
    };
    const first = await read();
    const share = {
      connectionId,
      grantee: 'team:bob',
      permissions: ['use'],
      expectedRevision: first.revision,
    };

    const created = await operation('admin', 'grants.create', share);
    expect(created.fault).toBeUndefined();
    await operation('admin', 'grants.revoke', { connectionId, grantee: 'team:bob' });
    // The same request again, as after a lost answer.
    const repeated = await operation('admin', 'grants.create', share);
    expect(repeated.fault, repeated.text).toBe('Conflict');
    const since = await read();
    expect(since.grants).toEqual([]);
    await run('bob');
    expect(responses()).toBe(0);

    // A share made on purpose names what its owner read since.
    const anew = await operation('admin', 'grants.create', {
      ...share,
      expectedRevision: since.revision,
    });
    expect(anew.fault, anew.text).toBeUndefined();
    await run('bob');
    expect(responses()).toBe(1);
  });

  test('a shared key is removed under its remover’s identity, and never removed then refused', async () => {
    const workspace = await sharedWorkspace();
    const { call, operation, directory, lookups } = workspace;
    const remover = directory.get('other-admin')!;
    const providers = async () => {
      const answered = await call('admin', 'GET', '/host/providers');
      return JSON.parse(answered.text) as {
        configurationRevision: string | null;
        providers: Array<{ name: string; hasKey: boolean }>;
      };
    };
    const revision = async () => {
      const current = await providers();
      return current.configurationRevision;
    };
    const stored = async () => {
      const current = await providers();
      return current.providers.find((entry) => entry.name === 'openai')!.hasKey;
    };

    // The membership ends after `survives` lookups of one removal, at each step of it in turn.
    let refused = 0;
    for (let survives = 0; ; survives += 1) {
      const connected = await call('admin', 'PUT', '/host/providers/openai', {
        apiKey: 'sk-test-connection-removal',
        operationId: `connect-${survives}`,
        expectedRevision: await revision(),
      });
      expect(connected.status, connected.text).toBe(200);
      const answered = await operation('admin', 'list');
      const listed = answered.result as {
        connections: Array<{ id: string; provider: string }>;
      };
      const connectionId = listed.connections.find((entry) => entry.provider === 'openai')!.id;
      const expectedRevision = await revision();
      let asked = 0;
      lookups.before = (owner) => {
        if (owner === remover.owner && ++asked > survives) directory.delete('other-admin');
      };
      const removed = await operation('other-admin', 'disconnect', {
        connectionId,
        operationId: `remove-${survives}`,
        expectedRevision,
      });
      lookups.before = undefined;
      const ended = !directory.has('other-admin');
      directory.set('other-admin', remover);
      expect(await stored(), removed.text).toBe(removed.fault !== undefined);
      if (removed.fault !== undefined) refused += 1;
      if (!ended) break;
    }
    expect(refused).toBeGreaterThan(0);
    const audit = await workspace.host.bureau.audit.query({
      type: 'provider.disconnected',
      limit: 100,
    });
    expect([...new Set(audit.records.map((record) => record.principal))]).toEqual([remover.owner]);
  });
});
