import type { ChatgptAccount } from '@lostgradient/chatgpt-sign-in';
import { createExampleHost, type ExampleHost } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing';
import { describe, expect, it } from 'bun:test';

import { createProviderAdmission } from './admission.ts';
import {
  createChatgptAccountBridge,
  createMemoryAccountEpoch,
  type ChatgptAccountFacts,
} from './chatgpt-account.ts';
import type { DiscoveryScope } from './discovery.ts';
import { createMemoryDiscoveryCache, createModelDiscovery } from './discovery.ts';
import {
  createFakeAdmissionAuthority,
  createFakeClock,
  createFakeDiscoveryProvider,
  createFakeFailureRecorder,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleCapability,
  exampleConnection,
  exampleSelection,
} from './testing.ts';

const owner = 'owner-1';
const installation = 'installation-1';

const connection = exampleConnection({
  id: 'chatgpt-plan',
  workspace: installation,
  owner: 'user',
  ownerId: owner,
  audience: 'local-home',
  runtime: 'local',
  auth: 'plan',
  billing: 'plan',
  reference: 'chatgpt-plan',
});

const discoveryRequest = {
  principal: owner,
  workspace: installation,
  operation: 'model.list',
  deployment: 'local-home',
};

const discoveryScope: DiscoveryScope = {
  workspace: installation,
  principal: owner,
  connectionId: connection.id,
};

const catalogAnswer = { models: [{ id: 'gpt-5', capabilities: ['chat'] }], health: 'healthy' };

/** A host that signs a fake account in and discovers its models through the shared ports. */
async function setup() {
  const host: ExampleHost = await createExampleHost({ scope: { owner, installation } });
  const facts: { -readonly [Field in keyof ChatgptAccountFacts]: ChatgptAccountFacts[Field] } = {
    revoked: false,
    deploymentAvailable: true,
  };
  const cache = createMemoryDiscoveryCache();
  const provider = createFakeDiscoveryProvider();
  const invalidated: DiscoveryScope[] = [];
  const epoch = createMemoryAccountEpoch();
  const bridge = createChatgptAccountBridge({
    scope: { owner, installation },
    epoch,
    facts: () => Promise.resolve({ ...facts }),
    connection: () => Promise.resolve(connection),
    invalidate: (scope) => {
      invalidated.push(scope);
      discovery.invalidate(scope);
    },
    discoveryScope,
  });
  const account: ChatgptAccount<string> = host.startSession({
    authority: bridge.authority,
    notify: bridge.notify,
  });
  const discovery = createModelDiscovery({
    authority: bridge.discoveryAuthority(account),
    provider: provider.provider,
    cache,
    clock: createFakeClock(),
    freshForMilliseconds: 60_000,
    quotaStaleAfterMilliseconds: 300_000,
  });

  async function signIn(): Promise<void> {
    const begun = await account.begin();
    host.listeners.at(-1)?.deliver(host.redirect(begun.authorizationUrl));
    expect(await begun.completion).toEqual({ status: 'completed' });
    await bridge.settled();
  }

  /** Starts a read and waits until the provider holds it, so a test changes the host mid-read. */
  async function parkedRead() {
    const calls = provider.calls.length;
    const pending = discovery.read(connection, discoveryRequest);
    await waitUntil(() => provider.calls.length > calls);
    // Wrapped, so awaiting this function does not wait for the read itself.
    return { result: pending };
  }

  return {
    host,
    facts,
    cache,
    provider,
    invalidated,
    epoch,
    bridge,
    account,
    discovery,
    signIn,
    parkedRead,
  };
}

type Context = Awaited<ReturnType<typeof setup>>;

/** Admission over the bridge: the host's policy, the account's identity, and the account's token. */
async function admissionOver(context: Context) {
  const view = await context.account.active();
  const policy = createFakeAdmissionAuthority({
    [connection.id]: exampleAdmissionSnapshot(connection, {
      capability: exampleCapability({
        provider: 'chatgpt',
        deployments: ['user-installation'],
        billing: ['plan'],
        modes: ['plan'],
      }),
      selection: exampleSelection(connection, { accountId: view.accountId ?? '' }),
      // The host's own record names no account: the bridge lays the signed-in account over it.
      accountId: 'host-record-without-account',
    }),
  });
  const reads: string[] = [];
  const admission = createProviderAdmission({
    authority: context.bridge.connectionAuthority(),
    admission: context.bridge.admissionAuthority(context.account, policy.port),
    failures: createFakeFailureRecorder().recorder,
    readCredential: async (reference) => {
      reads.push(reference);
      return context.account.accessToken();
    },
  });
  const admit = () =>
    admission.admit(connection, exampleAdmissionRequest(connection, { principal: owner }));
  return { admit, reads };
}

describe('the account workflow composed with discovery and admission', () => {
  it('discovers the account models and admits a call under the account token', async () => {
    const context = await setup();
    await context.signIn();
    expect(await context.epoch.current()).toBe('epoch-2');
    const { result: pending } = await context.parkedRead();
    context.provider.respond(catalogAnswer);
    const result = await pending;
    expect(result.ok).toBe(true);
    const { admit, reads } = await admissionOver(context);
    const admitted = await admit();
    expect(admitted.ok).toBe(true);
    expect(reads).toEqual(['chatgpt-plan']);
    expect(JSON.stringify(admitted.record)).not.toContain(
      context.host.issuer.issuedTokens[0] ?? 'unreachable',
    );
  });

  it('refuses a late catalog reply after sign-out and leaves nothing to republish', async () => {
    const context = await setup();
    await context.signIn();
    const { result: pending } = await context.parkedRead();
    await context.account.signOut();
    await context.bridge.settled();
    context.provider.respond(catalogAnswer);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(context.cache.entries()).toEqual([]);
    const calls = context.provider.calls.length;
    const again = await context.discovery.read(connection, discoveryRequest);
    expect(again).toMatchObject({ ok: false, failure: 'signed-out' });
    expect(context.provider.calls).toHaveLength(calls);
  });

  it('voids a read in flight when the epoch advances, though the account is still signed in', async () => {
    const context = await setup();
    await context.signIn();
    const { result: pending } = await context.parkedRead();
    await context.bridge.withdraw();
    context.provider.respond(catalogAnswer);
    expect(await pending).toMatchObject({ ok: false, failure: 'scope-changed' });
    expect(context.cache.entries()).toEqual([]);
  });

  it('voids a read in flight when the account signs out without telling the bridge', async () => {
    const context = await setup();
    const silent = context.host.startSession({
      authority: context.bridge.authority,
      notify: () => undefined,
    });
    const silentDiscovery = createModelDiscovery({
      authority: context.bridge.discoveryAuthority(silent),
      provider: context.provider.provider,
      cache: createMemoryDiscoveryCache(),
      clock: createFakeClock(),
      freshForMilliseconds: 60_000,
      quotaStaleAfterMilliseconds: 300_000,
    });
    const begun = await silent.begin();
    context.host.listeners.at(-1)?.deliver(context.host.redirect(begun.authorizationUrl));
    expect(await begun.completion).toEqual({ status: 'completed' });
    const calls = context.provider.calls.length;
    const pending = silentDiscovery.read(connection, discoveryRequest);
    await waitUntil(() => context.provider.calls.length > calls);
    await silent.signOut();
    context.provider.respond(catalogAnswer);
    expect(await pending).toMatchObject({ ok: false, failure: 'signed-out' });
  });

  it('drops the cached catalog the moment a transition changes the credential', async () => {
    const context = await setup();
    await context.signIn();
    const { result: pending } = await context.parkedRead();
    context.provider.respond(catalogAnswer);
    const read = await pending;
    expect(read.ok).toBe(true);
    expect(context.cache.entries()).toHaveLength(1);
    await context.account.signOut();
    await context.bridge.settled();
    expect(context.cache.entries()).toEqual([]);
    expect(context.invalidated).toContainEqual(discoveryScope);
  });

  it('advances the epoch on sign-in, sign-out and reauthorization only', async () => {
    const context = await setup();
    const before = context.invalidated.length;
    context.bridge.notify({ kind: 'cancelled' });
    context.bridge.notify({ kind: 'refused' });
    await context.bridge.settled();
    expect(await context.epoch.current()).toBe('epoch-1');
    expect(context.invalidated).toHaveLength(before);
    for (const kind of ['signed-in', 'signed-out', 'reauthorize']) context.bridge.notify({ kind });
    await context.bridge.settled();
    expect(await context.epoch.current()).toBe('epoch-4');
    expect(context.invalidated).toHaveLength(before + 3);
  });

  it('refuses admission for a revoked connection without reading the credential', async () => {
    const context = await setup();
    await context.signIn();
    const { admit, reads } = await admissionOver(context);
    const first = await admit();
    expect(first.ok).toBe(true);
    expect(reads).toHaveLength(1);
    context.facts.revoked = true;
    const refused = await admit();
    expect(refused.ok).toBe(false);
    expect(refused.record.reason).toBe('not-a-member');
    expect(reads).toHaveLength(1);
    // The account workflow refuses the same connection on its own authority read.
    expect(await context.account.active()).toMatchObject({
      state: 'unavailable',
      reason: 'revoked',
    });
  });

  it('refuses admission for a deployment that cannot hold the credential', async () => {
    const context = await setup();
    await context.signIn();
    const { admit, reads } = await admissionOver(context);
    context.facts.deploymentAvailable = false;
    const refused = await admit();
    expect(refused.ok).toBe(false);
    expect(refused.record.reason).toBe('not-a-member');
    expect(reads).toEqual([]);
  });

  it('refuses admission once the account has signed out: the host holds no policy for it', async () => {
    const context = await setup();
    await context.signIn();
    const { admit, reads } = await admissionOver(context);
    await context.account.signOut();
    const refused = await admit();
    expect(refused.ok).toBe(false);
    expect(refused.record.reason).toBe('missing-evidence');
    expect(reads).toEqual([]);
  });

  it('refuses a request from another principal, in discovery and in admission', async () => {
    const context = await setup();
    await context.signIn();
    const result = await context.discovery.read(connection, {
      ...discoveryRequest,
      principal: 'someone-else',
    });
    expect(result).toMatchObject({ ok: false, failure: 'refused' });
    const { admit, reads } = await admissionOver(context);
    const other = await createProviderAdmission({
      authority: context.bridge.connectionAuthority(),
      admission: context.bridge.admissionAuthority(
        context.account,
        createFakeAdmissionAuthority({ [connection.id]: exampleAdmissionSnapshot(connection) })
          .port,
      ),
      failures: createFakeFailureRecorder().recorder,
      readCredential: async (reference) => {
        reads.push(reference);
        return context.account.accessToken();
      },
    }).admit(connection, exampleAdmissionRequest(connection, { principal: 'someone-else' }));
    expect(other.ok).toBe(false);
    expect(reads).toEqual([]);
    const own = await admit();
    expect(own.ok).toBe(true);
  });

  it('answers null for a connection the host does not hold', async () => {
    const context = await setup();
    await context.signIn();
    expect(await context.bridge.connectionAuthority().lookup(discoveryRequest, 'other')).toBeNull();
    expect(
      await context.bridge.discoveryAuthority(context.account).lookup(discoveryRequest, 'other'),
    ).toBeNull();
  });
});
