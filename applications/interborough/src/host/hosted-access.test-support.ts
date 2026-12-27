/**
 * A fake Cloudflare Access team for hosted mode's tests (COR-2273): a signing key generated in the
 * process, the key set it publishes, tokens it signs, and a host that trusts them. Nothing here is
 * a real account, identity or credential.
 */
import { openBungalow } from '@lostgradient/bungalow';
import type { WorkspaceMembership } from '@lostgradient/bureau';
import { BUREAU_SCOPES } from '@lostgradient/bureau';
import { createAgent } from '@lostgradient/operative';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HostWorkspaceAuthentication } from './host-authority.ts';
import { startHost, type Host, type HostOptions } from './host.ts';

export const TEAM = 'fixture-team';
export const ISSUER = `https://${TEAM}.cloudflareaccess.com`;
export const AUDIENCE = 'fixture-audience-tag';
export const PUBLIC_ORIGIN = 'https://agents.example.com';
/** The fixture's clock, in milliseconds; tokens are written around it. */
export const NOW = Date.UTC(2026, 0, 15, 12);
const NOW_SECONDS = NOW / 1000;

/** The identities the fixture's actors file names, by the actor each is. */
export const IDENTITIES = {
  member: 'subject-of-member',
  administrator: 'subject-of-administrator',
} as const;

const directories: string[] = [];

/** Remove every file the fixtures wrote. */
export async function removeHostedFixtureFiles(): Promise<void> {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
}

/** An actors file holding `document`, as text when it is a string. */
export async function actorsFile(document: unknown = actorsDocument()): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-access-actors-'));
  directories.push(directory);
  const path = join(directory, 'actors.json');
  await writeFile(path, typeof document === 'string' ? document : JSON.stringify(document));
  return path;
}

export function actorsDocument(
  entries: readonly [actorId: string, subject: string][] = Object.entries(IDENTITIES),
) {
  return {
    version: 1,
    actors: entries.map(([actorId, subject]) => ({ issuer: ISSUER, subject, actorId })),
  };
}

const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;

export type SigningKey = {
  readonly identifier: string;
  readonly pair: CryptoKeyPair;
  readonly published: Readonly<Record<string, unknown>>;
};

export async function signingKey(identifier: string): Promise<SigningKey> {
  const pair = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    identifier,
    pair,
    published: { kid: identifier, kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e },
  };
}

function encode(value: unknown): string {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString(
    'base64url',
  );
}

/** The claims of a valid token for `subject` at {@link NOW}. */
export function claims(subject: string = IDENTITIES.member): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: [AUDIENCE],
    sub: subject,
    email: `${subject}@example.com`,
    iat: NOW_SECONDS - 60,
    nbf: NOW_SECONDS - 60,
    exp: NOW_SECONDS + 600,
  };
}

/** Sign a token with `key`; `header` overrides what the header says, not how it is signed. */
export async function signToken(
  key: SigningKey,
  payload: unknown,
  header: Record<string, unknown> = {},
): Promise<string> {
  const content = `${encode({ alg: 'RS256', kid: key.identifier, ...header })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key.pair.privateKey,
    new TextEncoder().encode(content),
  );
  return `${content}.${Buffer.from(signature).toString('base64url')}`;
}

/** A key set endpoint that serves `keys` as it is now and records each call. */
export function keyServer(keys: readonly SigningKey[]) {
  const server = {
    keys: [...keys],
    calls: [] as { url: string; init: RequestInit }[],
    /** Set to make every later call fail. */
    down: false,
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      server.calls.push({ url, init });
      if (server.down) return new Response('down', { status: 500 });
      return Response.json({ keys: server.keys.map((key) => key.published) });
    },
  };
  return server;
}

/** The members of the fixture's workspace; the tests change this map while the host runs. */
export function hostedMembers(workspaceId: string): Map<string, WorkspaceMembership> {
  return new Map<string, WorkspaceMembership>(
    Object.keys(IDENTITIES).map((actorId) => [
      actorId,
      {
        version: 1,
        workspaceId,
        actorId,
        actorKind: 'user',
        owner: `owner-${actorId}`,
        membershipRevision: 'membership-1',
        capabilities:
          actorId === 'administrator' ? ['workspace:use', 'workspace:manage'] : ['workspace:use'],
      },
    ]),
  );
}

export function hostedAuthentication(
  workspaceId: string,
  members: Map<string, WorkspaceMembership>,
): HostWorkspaceAuthentication {
  return {
    scopes: async () => [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
    workspace: {
      workspaceId,
      resolveMembership: async ({ subject }) => members.get(subject ?? '') ?? null,
      resolveOwnerMembership: async (owner) =>
        [...members.values()].find((member) => member.owner === owner) ?? null,
    },
  };
}

/** A home that exists, and the workspace identity it was given. */
export async function fixtureHome(): Promise<{ home: string; workspaceId: string }> {
  const home = await mkdtemp(join(tmpdir(), 'interborough-hosted-home-'));
  directories.push(home);
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: home },
  });
  const { workspaceId } = bungalow;
  await bungalow.close();
  return { home, workspaceId };
}

const hosts: Host[] = [];

/** Close every host the fixtures started, then remove their files. */
export async function closeHostedFixtures(): Promise<void> {
  for (const host of hosts.splice(0)) await host.close();
  await removeHostedFixtureFiles();
}

export const PRIVATE_SENTINEL = 'PRIVATE-HOSTED-SENTINEL';

/** The status a request was answered with; its body is cancelled. */
export async function statusOf(response: Promise<Response>): Promise<number> {
  const answered = await response;
  await answered.body?.cancel();
  return answered.status;
}

/**
 * A running hosted host with a member and an administrator, a signing key of its own, a clock the
 * test sets, and an agent, `waiting`, that answers once `release` is called.
 */
export async function startHostedHost(
  options: Partial<HostOptions> = {},
  /** Writes what the home holds before the host reads it, such as a plugin folder. */
  prepareHome: (home: string) => Promise<void> = async () => {},
) {
  const { home, workspaceId } = await fixtureHome();
  await prepareHome(home);
  const members = hostedMembers(workspaceId);
  const key = await signingKey('current');
  const keys = keyServer([key]);
  const clock = { time: NOW };
  const generation = Promise.withResolvers<void>();
  const host = await startHost({
    environment: {
      INTERBOROUGH_HOME: home,
      ...hostedVariables(await actorsFile()),
    },
    workspaceId,
    port: 0,
    plugins: [],
    workspaceAuthentication: hostedAuthentication(workspaceId, members),
    accessIdentity: { now: () => clock.time, fetch: keys.fetch },
    extraAgents: {
      agents: {
        waiting: createAgent({
          name: 'waiting',
          generate: async () => {
            await generation.promise;
            return { content: PRIVATE_SENTINEL, toolCalls: [] };
          },
        }),
      },
    },
    ...options,
  });
  hosts.push(host);
  const token = (actorId: keyof typeof IDENTITIES = 'member') =>
    signToken(key, claims(IDENTITIES[actorId]));
  /** A request as the proxy forwards a same-origin browser's: the public `Host`, and a token. */
  const request = (path: string, assertion?: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has('host')) headers.set('host', new URL(PUBLIC_ORIGIN).host);
    if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
    if (assertion !== undefined) headers.set('cf-access-jwt-assertion', assertion);
    return fetch(new URL(path, host.url), { ...init, headers });
  };
  /** A run of `actorId`'s that waits, and the request that attaches to its event stream. */
  const run = async (actorId: keyof typeof IDENTITIES = 'member') => {
    const started = await host.bureau.tasks.start('waiting', 'ordinary input', {
      principal: `owner-${actorId}`,
    });
    return {
      finish: async () => {
        generation.resolve();
        await started.result().catch(() => {});
      },
      attach: (assertion?: string, headers: Record<string, string> = {}) =>
        request(`/bureau/ag-ui/runs/${encodeURIComponent(started.id)}`, assertion, {
          headers: { accept: 'text/event-stream', ...headers },
        }),
    };
  };
  return { host, home, workspaceId, members, key, keys, clock, token, request, run, generation };
}

/** The variables that turn hosted mode on. */
export function hostedVariables(actorsPath: string): Record<string, string> {
  return {
    INTERBOROUGH_HOSTED: '1',
    INTERBOROUGH_HOSTED_ORIGIN: PUBLIC_ORIGIN,
    INTERBOROUGH_ACCESS_TEAM_DOMAIN: TEAM,
    INTERBOROUGH_ACCESS_AUDIENCE: AUDIENCE,
    INTERBOROUGH_ACCESS_ACTORS: actorsPath,
  };
}
