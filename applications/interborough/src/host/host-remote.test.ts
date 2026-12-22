/**
 * COR-1764: what the host does with the remote variables that needs no database. Remote mode is
 * chosen by `INTERBOROUGH_DATABASE_URL` and `INTERBOROUGH_BUCKET` in the environment the host is
 * given, and an empty value counts as unset. The host with a database and two hosts at once are in
 * `remote-host.slow.test.ts` and `remote-overlap.slow.test.ts`.
 */
import type { WorkspaceMembership } from '@lostgradient/bureau';
import { createS3TestServer, type S3TestServer } from '@lostgradient/testing/s3-server';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost, type Host } from './host.ts';
import {
  closeHostedFixtures,
  PRIVATE_SENTINEL,
  startHostedHost,
  statusOf,
} from './hosted-access.test-support.ts';
import { TEST_ANSWER_ENCRYPTION_KEY } from './remote-backends.test-support.ts';

const directories: string[] = [];
const hosts: Host[] = [];
const servers: S3TestServer[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const server of servers.splice(0)) await server.stop();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function remoteVariables(server: S3TestServer): Record<string, string> {
  const client = server.clientOptions();
  return {
    INTERBOROUGH_DATABASE_URL: 'postgresql://user:never-shown@127.0.0.1:1/unreachable',
    INTERBOROUGH_BUCKET: client.bucket,
    S3_ENDPOINT: client.endpoint,
    S3_REGION: client.region,
    S3_ACCESS_KEY_ID: client.accessKeyId,
    S3_SECRET_ACCESS_KEY: client.secretAccessKey,
    INTERBOROUGH_SECRET_DELEGATION_SECRET: 'delegation-secret-for-the-test-0123456789',
  };
}

/** A free port: bound and released, so a listener that started on it would hold it. */
async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  if (port === undefined) throw new Error('The probe listener has no port.');
  return port;
}

describe('remote mode needs the approval secret', () => {
  test.each([
    ['unset', undefined],
    ['empty', ''],
  ])(
    'stops a host whose INTERBOROUGH_SECRET_APPROVAL_SECRET is %s, before any listener',
    async (_name, value) => {
      const server = createS3TestServer();
      servers.push(server);
      const port = await freePort();
      const environment: Record<string, string> = { ...remoteVariables(server) };
      if (value !== undefined) environment['INTERBOROUGH_SECRET_APPROVAL_SECRET'] = value;

      const failure = await startHost({ environment, port }).then(
        (host) => {
          hosts.push(host);
          return undefined;
        },
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      const message = (failure as Error).message;
      expect(message).toContain('INTERBOROUGH_SECRET_APPROVAL_SECRET');
      // Nothing a credential could appear in: not the database URL, not an S3 key.
      expect(message).not.toContain('never-shown');
      expect(message).not.toContain(server.clientOptions().secretAccessKey);
      // No listener started: the port the host would have taken is still free.
      const listener = Bun.serve({ port, fetch: () => new Response() });
      await listener.stop(true);
    },
  );
});

describe('remote mode needs the answer encryption key (COR-1920)', () => {
  test('stops a host without INTERBOROUGH_SECRET_ANSWER_ENCRYPTION_KEY, before any listener', async () => {
    const server = createS3TestServer();
    servers.push(server);
    const port = await freePort();
    const environment = {
      ...remoteVariables(server),
      INTERBOROUGH_SECRET_APPROVAL_SECRET: 'approval-secret-for-the-test-0123456789',
    };

    const failure = await startHost({ environment, port }).then(
      (host) => {
        hosts.push(host);
        return undefined;
      },
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toContain('INTERBOROUGH_SECRET_ANSWER_ENCRYPTION_KEY');
    expect(message).not.toContain('never-shown');
    const listener = Bun.serve({ port, fetch: () => new Response() });
    await listener.stop(true);
  });
});

describe('remote mode needs the delegation secret', () => {
  test('stops before listening when INTERBOROUGH_SECRET_DELEGATION_SECRET is unset', async () => {
    const server = createS3TestServer();
    servers.push(server);
    const port = await freePort();
    const {
      INTERBOROUGH_SECRET_DELEGATION_SECRET: _delegation,
      ...environment
    }: Record<string, string> = {
      ...remoteVariables(server),
      INTERBOROUGH_SECRET_APPROVAL_SECRET: 'approval-secret-for-the-test-0123456789',
      INTERBOROUGH_SECRET_ANSWER_ENCRYPTION_KEY: TEST_ANSWER_ENCRYPTION_KEY,
    };

    const failure = await startHost({ environment, port }).then(
      (host) => {
        hosts.push(host);
        return undefined;
      },
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('INTERBOROUGH_SECRET_DELEGATION_SECRET');
    const listener = Bun.serve({ port, fetch: () => new Response() });
    await listener.stop(true);
  });
});

describe('local mode', () => {
  test('creates and reuses the local delegation secret across restarts', async () => {
    const home = await mkdtemp(join(tmpdir(), 'interborough-local-delegation-'));
    directories.push(home);
    const first = await startHost({ environment: { INTERBOROUGH_HOME: home }, port: 0 });
    const secretPath = join(home, 'secrets', 'delegation-secret');
    const firstSecret = await readFile(secretPath, 'utf8');
    await first.close();
    hosts.splice(hosts.indexOf(first), 1);

    const second = await startHost({ environment: { INTERBOROUGH_HOME: home }, port: 0 });
    hosts.push(second);
    expect(await readFile(secretPath, 'utf8')).toBe(firstSecret);
  });

  test.each([
    ['unset', {}],
    ['empty', { INTERBOROUGH_DATABASE_URL: '', INTERBOROUGH_BUCKET: '' }],
  ])('is the mode when the remote variables are %s', async (_name, remote) => {
    const home = await mkdtemp(join(tmpdir(), 'interborough-remote-off-'));
    directories.push(home);
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home, ...remote },
      port: 0,
    });
    hosts.push(host);

    expect(host.database).toEqual({ kind: 'sqlite', path: join(home, 'database.sqlite') });
    const response = await fetch(new URL('/host/paths', host.url));
    const paths = (await response.json()) as {
      mode: string;
      agentDirectory: string;
    };
    expect(paths.mode).toBe('local');
    expect((paths as { database?: unknown }).database).toEqual(host.database);
    expect(paths.agentDirectory).toBe(join(home, 'agents'));
    const snapshot = await host.bureau.settings.get();
    expect(snapshot.keys['durableOwnership.ownership']?.locked).toBe(false);
  });

  // COR-1797: a person's host keeps every setting editable; only remote mode locks these. The
  // remote refusals are in `remote-host.slow.test.ts`.
  test.each([
    ['durableOwnership.ownership', 'none'],
    ['maintenance', 'manual'],
    ['durable', false],
    ['engine.workflowClaimTtl', 30_000],
    ['engine.workflowClaimRenewInterval', 5_000],
    ['engine.maxConcurrentRuns', 6],
  ] as const)('leaves %s editable', async (key, value) => {
    const home = await mkdtemp(join(tmpdir(), 'interborough-local-settings-'));
    directories.push(home);
    const host = await startHost({ environment: { INTERBOROUGH_HOME: home }, port: 0 });
    hosts.push(host);

    const snapshot = await host.bureau.settings.get();
    expect(snapshot.keys[key]?.locked).toBe(false);
    const stored = await host.bureau.settings.update(
      { [key]: value },
      { expectedRevision: snapshot.revision },
    );
    expect(stored).toMatchObject({ outcome: 'applied' });
  });
});

describe('a hosted member, administrator and revoked identity (COR-2273)', () => {
  afterEach(closeHostedFixtures);

  const workspaceActor = async (response: Response) => {
    const { workspace } = (await response.json()) as { workspace: { actorId: string } };
    return workspace.actorId;
  };

  test('serves a member its own principal and refuses administration, over HTTP', async () => {
    const { request, token } = await startHostedHost();
    const principal = await request('/api/v1/principal', await token('member'));
    expect(principal.status).toBe(200);
    expect(await workspaceActor(principal)).toBe('member');
    expect(await statusOf(request('/host/providers', await token('member')))).toBe(403);
  });

  test('serves an administrator both, and stops at the request after its role is removed', async () => {
    const { request, token, members } = await startHostedHost();
    const assertion = await token('administrator');
    expect(await workspaceActor(await request('/api/v1/principal', assertion))).toBe(
      'administrator',
    );
    expect(await statusOf(request('/host/providers', assertion))).toBe(200);
    members.set('administrator', {
      ...members.get('administrator')!,
      capabilities: ['workspace:use'],
    });
    expect(await statusOf(request('/host/providers', assertion))).toBe(403);
  });

  const revocations = [
    ['removed', (members: Map<string, WorkspaceMembership>) => members.delete('member')],
    [
      'marked revoked',
      (members: Map<string, WorkspaceMembership>) =>
        members.set('member', { ...members.get('member')!, capabilities: [] }),
    ],
  ] as const;

  test.each(revocations)('refuses a member who is %s, over HTTP', async (_name, revoke) => {
    const { request, token, members } = await startHostedHost();
    const assertion = await token('member');
    expect(await statusOf(request('/api/v1/principal', assertion))).toBe(200);
    revoke(members);
    expect(await statusOf(request('/api/v1/principal', assertion))).toBe(403);
  });

  test.each(['member', 'administrator'] as const)(
    'lets the %s open its stream again',
    async (actorId) => {
      const { token, run } = await startHostedHost();
      const stream = await run(actorId);
      try {
        // A client resumes a stream it held with the last event it saw (COR-1727).
        for (const resume of [{}, { 'last-event-id': '1' }]) {
          const response = await stream.attach(await token(actorId), resume);
          expect(response.status).toBe(200);
          await response.body!.cancel();
        }
      } finally {
        await stream.finish();
      }
    },
  );

  test.each(revocations)(
    'does not let a member who is %s while its stream is open reconnect, or receive on it',
    async (_name, revoke) => {
      const { token, run, members } = await startHostedHost();
      const stream = await run('member');
      try {
        const assertion = await token('member');
        const open = await stream.attach(assertion);
        expect(open.status).toBe(200);
        const reader = open.body!.getReader();
        await reader.read();
        revoke(members);
        expect(await statusOf(stream.attach(assertion, { 'last-event-id': '1' }))).toBe(403);
        await stream.finish();
        const decoder = new TextDecoder();
        let after = '';
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          after += decoder.decode(part.value, { stream: true });
        }
        expect(after).not.toContain(PRIVATE_SENTINEL);
      } finally {
        await stream.finish();
      }
    },
  );
});

describe('the bucket the host is pointed at', () => {
  test('fences a delete on a stale ETag, which the README relies on', async () => {
    // COR-1764 carry-over from COR-1762: Bureau's object sources send `If-Match` on a delete, and
    // whether a store honors it differs (AWS honors it only for directory buckets). This is the
    // store the overlap test targets, so the behavior is probed here rather than assumed.
    const server = createS3TestServer();
    servers.push(server);
    const client = new Bun.S3Client(server.clientOptions());
    server.put('probe/object.md', 'one');
    const staleDelete = await fetch(client.presign('probe/object.md', { method: 'DELETE' }), {
      method: 'DELETE',
      headers: { 'If-Match': '"not-the-etag"' },
    });
    expect(staleDelete.status).toBe(412);
    expect(server.objects().has('probe/object.md')).toBe(true);
    const currentTag = server.put('probe/object.md', 'one');
    const matchedDelete = await fetch(client.presign('probe/object.md', { method: 'DELETE' }), {
      method: 'DELETE',
      headers: { 'If-Match': currentTag },
    });
    expect(matchedDelete.status).toBe(204);
    expect(server.objects().has('probe/object.md')).toBe(false);
  });
});

describe('a malformed database URL', () => {
  test('stops the host without quoting the URL, which holds the password', async () => {
    const server = createS3TestServer();
    servers.push(server);
    const environment = {
      ...remoteVariables(server),
      INTERBOROUGH_DATABASE_URL: 'not a url with password hunter2-never-shown',
      INTERBOROUGH_SECRET_APPROVAL_SECRET: 'approval-secret-for-the-test-0123456789',
      INTERBOROUGH_SECRET_ANSWER_ENCRYPTION_KEY: TEST_ANSWER_ENCRYPTION_KEY,
    };

    const failure = await startHost({ environment, port: 0 }).then(
      (host) => {
        hosts.push(host);
        return undefined;
      },
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain('hunter2');
    expect(JSON.stringify(failure)).not.toContain('hunter2');
    expect(JSON.stringify((failure as Error).cause ?? null)).not.toContain('hunter2');
  });
});
