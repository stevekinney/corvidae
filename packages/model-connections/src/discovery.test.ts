import { waitUntil } from '@lostgradient/testing';
import { describe, expect, it } from 'bun:test';
import {
  classifyDiscoveryFailure,
  createMemoryDiscoveryCache,
  createModelDiscovery,
  DiscoveryFailure,
  ProviderFailure,
  type DiscoveryProviderFailureCode,
  type DiscoveryResult,
  type DiscoverySnapshot,
  type ModelConnection,
} from './index.ts';
import {
  createFakeClock,
  createFakeDiscoveryAuthority,
  createFakeDiscoveryProvider,
  exampleConnection,
  exampleDiscoverySnapshot,
} from './testing.ts';

const freshFor = 60_000;
const quotaStaleAfter = 300_000;
const secret = 'sk-test-throwaway-0123456789';

const request = {
  principal: 'user-1',
  workspace: 'workspace-1',
  operation: 'model.list',
  deployment: 'hosted-eu',
};

/** What the running test's fakes have done so far: provider calls, authority lookups and cache entries. */
let activity: () => number = () => 0;

/**
 * Wait until the fakes go quiet: two checks, an event-loop turn apart, see the same activity. An
 * event-loop turn drains every queued microtask, so a read that is parked at the provider has
 * reached it and every other read has advanced as far as it can. No timer is involved, so the fake
 * clock stays in charge, and the only deadline is the awake-time hang guard.
 */
async function settle(): Promise<void> {
  let previous = -1;
  await waitUntil(() => {
    const current = activity();
    const quiet = current === previous;
    previous = current;
    return quiet;
  });
}

function answer(
  ids: readonly string[] = ['model-a'],
  extra: Record<string, unknown> = {},
  capabilities: readonly string[] = ['chat'],
): unknown {
  return {
    models: ids.map((id) => ({ id, capabilities })),
    health: 'healthy',
    ...extra,
  };
}

function setup(
  options: { readonly freshForMilliseconds?: number; readonly connection?: ModelConnection } = {},
) {
  const connection = options.connection ?? exampleConnection({ id: 'connection-1' });
  const authority = createFakeDiscoveryAuthority({
    [connection.id]: exampleDiscoverySnapshot(connection),
  });
  const clock = createFakeClock();
  const fake = createFakeDiscoveryProvider();
  const cache = createMemoryDiscoveryCache();
  const discovery = createModelDiscovery({
    authority: authority.port,
    provider: fake.provider,
    cache,
    clock,
    freshForMilliseconds: options.freshForMilliseconds ?? freshFor,
    quotaStaleAfterMilliseconds: quotaStaleAfter,
  });
  const cached = (): number => cache.entries().length;
  activity = () => fake.calls.length + authority.lookups() + cached();
  return { connection, authority, clock, fake, cache, discovery, cached };
}

function catalogOf(result: DiscoveryResult) {
  if (!result.ok) throw new Error(`expected a catalog, got ${result.failure}`);
  return result.catalog;
}

/** A host disconnect: it advances the scope's epoch, then an instance purges its cache. */
function disconnect(context: ReturnType<typeof setup>): void {
  context.authority.set(
    context.connection.id,
    exampleDiscoverySnapshot(context.connection, { epoch: 'epoch-2' }),
  );
  context.discovery.invalidate({
    workspace: request.workspace,
    principal: request.principal,
    connectionId: context.connection.id,
  });
}

async function readOnce(
  context: ReturnType<typeof setup>,
  response: unknown,
): Promise<DiscoveryResult> {
  const pending = context.discovery.read(context.connection, request);
  await settle();
  context.fake.respond(response);
  return pending;
}

describe('quota readings (AC1)', () => {
  it('reads unknown when the provider reports no quota, and invents nothing', async () => {
    const context = setup();
    const catalog = catalogOf(await readOnce(context, answer()));
    expect(catalog.quota).toEqual({ state: 'unknown' });
    expect(JSON.stringify(catalog)).not.toMatch(/unlimited|dollar|estimate|remaining|limit/i);
  });

  it('reads a measured zero as zero, distinct from unknown', async () => {
    const context = setup();
    const catalog = catalogOf(
      await readOnce(context, answer(['model-a'], { quota: { remaining: 0, unit: 'credits' } })),
    );
    expect(catalog.quota).toEqual({ state: 'measured-zero', remaining: 0, unit: 'credits' });
  });

  it('reads a measured positive balance with only the fields the provider supplied', async () => {
    const context = setup();
    const catalog = catalogOf(
      await readOnce(context, answer(['model-a'], { quota: { remaining: 7 } })),
    );
    expect(catalog.quota).toEqual({ state: 'measured', remaining: 7 });
    expect(Object.keys(catalog.quota).toSorted()).toEqual(['remaining', 'state']);
  });

  it('carries units, limit, reset time, source and observation time only when supplied', async () => {
    const context = setup();
    const resetsAt = context.clock.now() + 1_000;
    const observedAt = context.clock.now() - 10;
    const quota = {
      remaining: 3,
      limit: 10,
      unit: 'requests',
      resetsAt,
      source: 'header',
      observedAt,
    };
    const catalog = catalogOf(await readOnce(context, answer(['model-a'], { quota })));
    expect(catalog.quota).toEqual({ state: 'measured', ...quota });
  });

  it('turns a measurement stale when the clock passes the stale age', async () => {
    const context = setup({ freshForMilliseconds: 10 * 60_000 });
    catalogOf(await readOnce(context, answer(['model-a'], { quota: { remaining: 5 } })));
    context.clock.advance(quotaStaleAfter);
    expect(catalogOf(await context.discovery.read(context.connection, request)).quota).toEqual({
      state: 'measured',
      remaining: 5,
    });
    context.clock.advance(1);
    const stale = catalogOf(await context.discovery.read(context.connection, request));
    expect(stale.status).toBe('fresh');
    expect(stale.quota).toEqual({ state: 'stale', lastRemaining: 5 });
    expect(stale.quota).not.toHaveProperty('remaining');
    expect(context.fake.calls).toHaveLength(1);
  });

  it('judges staleness from the provider observation time when one is supplied', async () => {
    const context = setup();
    const observedAt = context.clock.now() - quotaStaleAfter - 1;
    const catalog = catalogOf(
      await readOnce(context, answer(['model-a'], { quota: { remaining: 0, observedAt } })),
    );
    expect(catalog.quota).toEqual({ state: 'stale', lastRemaining: 0, observedAt });
  });

  it('turns a measurement stale once its reset time has passed', async () => {
    const context = setup({ freshForMilliseconds: 10 * 60_000 });
    const resetsAt = context.clock.now() + 1_000;
    const first = catalogOf(
      await readOnce(context, answer(['model-a'], { quota: { remaining: 0, resetsAt } })),
    );
    expect(first.quota.state).toBe('measured-zero');
    context.clock.advance(1_000);
    const later = catalogOf(await context.discovery.read(context.connection, request));
    expect(later.quota).toEqual({ state: 'stale', lastRemaining: 0, resetsAt });
  });

  it('rejects a provider answer that claims an unlimited balance or a dollar estimate', async () => {
    for (const quota of [
      { remaining: 1, unlimited: true },
      { remaining: 1, estimatedDollars: 2 },
    ]) {
      const context = setup();
      const result = await readOnce(context, answer(['model-a'], { quota }));
      expect(result).toMatchObject({ ok: false, failure: 'malformed-response' });
    }
  });
});

describe('a failed refresh is never authorization (AC2)', () => {
  it('keeps prior rows only as explicitly stale and unavailable', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer(['model-a'], { quota: { remaining: 4 } })));
    context.clock.advance(freshFor);
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.fake.fail(new DiscoveryFailure('unreachable'));
    const result = await pending;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure).toBe('unreachable');
    expect(result).not.toHaveProperty('catalog');
    expect(result.stale).toMatchObject({ status: 'stale', available: false });
    expect(result.stale?.models.map((model) => model.id)).toEqual(['model-a']);
    expect(result.stale?.health.status).toBe('unavailable');
    expect(result.stale?.quota).toEqual({ state: 'stale', lastRemaining: 4 });
  });

  it('returns no stale rows when there were none', async () => {
    const context = setup();
    const result = await readOnce(context, null);
    expect(result).toEqual({
      ok: false,
      failure: 'malformed-response',
      issues: [{ code: 'not-an-object', path: '*' }],
    });
  });

  it('serves stale rows for a malformed refresh, never as fresh', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    context.clock.advance(freshFor);
    const result = await readOnce(context, { models: [{ id: 'model-b' }] });
    expect(result).toMatchObject({ ok: false, failure: 'malformed-response' });
    if (result.ok) return;
    expect(result.stale?.models.map((model) => model.id)).toEqual(['model-a']);
    expect(result.stale?.available).toBe(false);
  });

  it('serves stale rows when the deployment is unavailable, without calling the provider', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    context.clock.advance(freshFor);
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { deploymentAvailable: false }),
    );
    const result = await context.discovery.read(context.connection, request);
    expect(result).toMatchObject({ ok: false, failure: 'deployment-unavailable' });
    expect(context.fake.calls).toHaveLength(1);
    if (!result.ok) expect(result.stale?.available).toBe(false);
  });

  it.each(['reauthorize', 'signed-out'] as const)(
    'drops prior rows when the provider says %s',
    async (code) => {
      const context = setup();
      catalogOf(await readOnce(context, answer()));
      context.clock.advance(freshFor);
      const pending = context.discovery.read(context.connection, request);
      await settle();
      context.fake.fail(new DiscoveryFailure(code));
      const result = await pending;
      expect(result).toEqual({ ok: false, failure: code });
      expect(context.cached()).toBe(0);
    },
  );

  it('refuses a replaced revision mid-flight and publishes nothing from the old response', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    const replacement = exampleConnection({ id: 'connection-1', revision: 2 });
    context.authority.set(replacement.id, exampleDiscoverySnapshot(replacement));
    context.fake.respond(answer(['old-account-model']));
    expect(await pending).toEqual({ ok: false, failure: 'refused', reason: 'stale-revision' });
    expect(context.cached()).toBe(0);
    const next = context.discovery.read(replacement, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['new-account-model']));
    expect(catalogOf(await next).models.map((model) => model.id)).toEqual(['new-account-model']);
  });

  it('refuses a replaced account mid-flight and never serves its rows to the new account', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { accountId: 'account-2' }),
    );
    context.fake.respond(answer(['account-one-model']));
    expect(await pending).toEqual({ ok: false, failure: 'scope-changed' });
    expect(context.cached()).toBe(0);
    const next = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls.at(-1)?.accountId).toBe('account-2');
    context.fake.respond(answer(['account-two-model']));
    expect(catalogOf(await next).models.map((model) => model.id)).toEqual(['account-two-model']);
  });

  it('refuses when access is revoked mid-flight', async () => {
    for (const revoke of [
      (context: ReturnType<typeof setup>) =>
        context.authority.set(
          context.connection.id,
          exampleDiscoverySnapshot(context.connection, { memberOfWorkspace: false }),
        ),
      (context: ReturnType<typeof setup>) => context.authority.set(context.connection.id, null),
    ]) {
      const context = setup();
      const pending = context.discovery.read(context.connection, request);
      await settle();
      revoke(context);
      context.fake.respond(answer(['revoked-model']));
      const result = await pending;
      expect(result).toMatchObject({ ok: false, failure: 'refused' });
      expect(result).not.toHaveProperty('stale');
      expect(context.cached()).toBe(0);
    }
  });

  it('refuses when the account signs out mid-flight, and old rows do not return on sign-in', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { signedIn: false }),
    );
    context.fake.respond(answer(['signed-out-model']));
    expect(await pending).toEqual({ ok: false, failure: 'signed-out' });
    expect(context.cached()).toBe(0);
    context.authority.set(context.connection.id, exampleDiscoverySnapshot(context.connection));
    const next = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['fresh-model']));
    expect(catalogOf(await next).models.map((model) => model.id)).toEqual(['fresh-model']);
  });

  it('removes prior rows the moment the host revokes or signs out, with no stale copy', async () => {
    const granted = exampleConnection({
      id: 'connection-1',
      owner: 'organization',
      ownerId: 'organization-1',
    });
    const withdrawals: readonly (readonly [string, Partial<DiscoverySnapshot> | null])[] = [
      ['membership', { memberOfWorkspace: false }],
      ['sign-out', { signedIn: false }],
      ['organization grant', { grantedOrganizations: [] }],
      ['connection removal', null],
    ];
    for (const [name, change] of withdrawals) {
      const context = setup({ connection: granted });
      const grant = { grantedOrganizations: ['organization-1'] };
      context.authority.set(granted.id, exampleDiscoverySnapshot(granted, grant));
      catalogOf(await readOnce(context, answer()));
      context.authority.set(
        granted.id,
        change === null ? null : exampleDiscoverySnapshot(granted, { ...grant, ...change }),
      );
      const result = await context.discovery.read(granted, request);
      expect(result.ok, name).toBe(false);
      expect(result, name).not.toHaveProperty('stale');
      expect(context.cached(), name).toBe(0);
    }
  });

  it('does not let a flight begun before a sign-out be joined or published after sign-in', async () => {
    const context = setup();
    const old = context.discovery.read(context.connection, request);
    await settle();
    const signedOut = exampleDiscoverySnapshot(context.connection, {
      signedIn: false,
      epoch: 'epoch-2',
    });
    context.authority.set(context.connection.id, signedOut);
    expect(await context.discovery.read(context.connection, request)).toEqual({
      ok: false,
      failure: 'signed-out',
    });
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { epoch: 'epoch-3' }),
    );
    const later = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['before-sign-out']));
    context.fake.respond(answer(['after-sign-in']));
    expect(await old).toEqual({ ok: false, failure: 'scope-changed' });
    expect(catalogOf(await later).models.map((model) => model.id)).toEqual(['after-sign-in']);
  });

  it('gives two readers of one failed request the same failure', async () => {
    const context = setup();
    const first = context.discovery.read(context.connection, request);
    const second = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(1);
    context.fake.fail(new DiscoveryFailure('reauthorize'));
    expect(await Promise.all([first, second])).toEqual([
      { ok: false, failure: 'reauthorize' },
      { ok: false, failure: 'reauthorize' },
    ]);
  });

  it('does not let a provider forge a decision that belongs to the host', async () => {
    for (const forged of ['refused', 'invalidated', 'scope-changed', 'authority-unavailable']) {
      const context = setup();
      catalogOf(await readOnce(context, answer()));
      context.clock.advance(freshFor);
      const pending = context.discovery.read(context.connection, request);
      await settle();
      context.fake.fail({ code: forged });
      const result = await pending;
      expect(result, forged).toMatchObject({ ok: false, failure: 'unreachable' });
      if (!result.ok) expect(result.stale?.available).toBe(false);
    }
  });

  it('does not serve a fresh cached catalog while the deployment is unavailable', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { deploymentAvailable: false }),
    );
    const result = await context.discovery.read(context.connection, request);
    expect(result).toMatchObject({ ok: false, failure: 'deployment-unavailable' });
    if (!result.ok) expect(result.stale).toMatchObject({ status: 'stale', available: false });
  });

  it('does not publish an available catalog when the deployment goes down mid-flight', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { deploymentAvailable: false }),
    );
    context.fake.respond(answer());
    expect(await pending).toEqual({ ok: false, failure: 'deployment-unavailable' });
    expect(context.cached()).toBe(0);
  });

  it('treats a snapshot without an account as unavailable authority', async () => {
    const context = setup();
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { accountId: '' }),
    );
    expect(await context.discovery.read(context.connection, request)).toEqual({
      ok: false,
      failure: 'authority-unavailable',
    });
    expect(context.fake.calls).toHaveLength(0);
  });

  it('voids a read whose completion lookup is parked when the host disconnects', async () => {
    const context = setup();
    let lookups = 0;
    let release: () => void = () => undefined;
    const parked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const discovery = createModelDiscovery({
      authority: {
        lookup: async (lookupRequest, connectionId) => {
          lookups += 1;
          if (lookups === 2) await parked;
          return context.authority.port.lookup(lookupRequest, connectionId);
        },
      },
      provider: context.fake.provider,
      cache: context.cache,
      clock: context.clock,
      freshForMilliseconds: freshFor,
      quotaStaleAfterMilliseconds: quotaStaleAfter,
    });
    const pending = discovery.read(context.connection, request);
    await settle();
    context.fake.respond(answer(['disconnected-model']));
    await settle();
    expect(lookups).toBe(2);
    disconnect(context);
    release();
    expect(await pending).toEqual({ ok: false, failure: 'scope-changed' });
    expect(context.cached()).toBe(0);
  });

  it('voids an in-flight read when the host disconnects the scope', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    disconnect(context);
    context.fake.respond(answer(['disconnected-model']));
    expect(await pending).toEqual({ ok: false, failure: 'scope-changed' });
    expect(context.cached()).toBe(0);
  });

  it('does not depend on invalidate: a host epoch change alone voids an in-flight read', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { epoch: 'epoch-2' }),
    );
    context.fake.respond(answer(['voided-model']));
    expect(await pending).toEqual({ ok: false, failure: 'scope-changed' });
    expect(context.cached()).toBe(0);
  });

  describe('an older completion never overwrites a newer entry', () => {
    /** An instance whose Nth authority lookup parks until `release` is called. */
    function parkingInstance(context: ReturnType<typeof setup>, parkOn: number) {
      let lookups = 0;
      let release: () => void = () => undefined;
      const parked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const discovery = createModelDiscovery({
        authority: {
          lookup: async (lookupRequest, connectionId) => {
            lookups += 1;
            if (lookups === parkOn) await parked;
            return context.authority.port.lookup(lookupRequest, connectionId);
          },
        },
        provider: context.fake.provider,
        cache: context.cache,
        clock: context.clock,
        freshForMilliseconds: freshFor,
        quotaStaleAfterMilliseconds: quotaStaleAfter,
      });
      return { discovery, release: () => release(), lookups: () => lookups };
    }

    async function run(newerReader: 'same instance' | 'another instance') {
      const context = setup();
      const older = parkingInstance(context, 2);
      const pending = older.discovery.read(context.connection, request);
      await settle();
      context.fake.respond(answer(['older-model'], { quota: { remaining: 1 } }, ['older']));
      await settle();
      expect(older.lookups()).toBe(2);
      context.clock.advance(1_000);
      const newerReaderInstance =
        newerReader === 'same instance' ? older.discovery : context.discovery;
      const newer = newerReaderInstance.read(context.connection, request);
      await settle();
      expect(context.fake.calls).toHaveLength(2);
      context.fake.respond(answer(['newer-model'], { quota: { remaining: 9 } }, ['newer']));
      const newerCatalog = catalogOf(await newer);
      expect(newerCatalog.models[0]?.id).toBe('newer-model');
      older.release();
      const olderCatalog = catalogOf(await pending);
      const entries = context.cache.entries();
      expect(entries).toHaveLength(1);
      expect(entries[0]?.[1].models.map((model) => model.id)).toEqual(['newer-model']);
      expect(entries[0]?.[1].quota).toEqual({ remaining: 9 });
      expect(olderCatalog.models.map((model) => model.id)).toEqual(['newer-model']);
      // The next reader is served the newer entry without a provider call.
      const again = catalogOf(await context.discovery.read(context.connection, request));
      expect(again.models.map((model) => model.id)).toEqual(['newer-model']);
      expect(context.fake.calls).toHaveLength(2);
    }

    it('with the newer read on the same instance', () => run('same instance'));
    it('with the newer read on another instance sharing the cache', () => run('another instance'));

    it('does not let a failure from an older epoch purge or evict a newer read', async () => {
      const context = setup();
      const old = context.discovery.read(context.connection, request);
      await settle();
      context.authority.set(
        context.connection.id,
        exampleDiscoverySnapshot(context.connection, { epoch: 'epoch-2' }),
      );
      const replacement = context.discovery.read(context.connection, request);
      await settle();
      expect(context.fake.calls).toHaveLength(2);
      context.fake.fail(new DiscoveryFailure('reauthorize'));
      expect(await old).toEqual({ ok: false, failure: 'scope-changed' });
      const joiner = context.discovery.read(context.connection, request);
      await settle();
      expect(context.fake.calls).toHaveLength(2);
      context.fake.respond(answer(['replacement-model']));
      expect(catalogOf(await replacement).models[0]?.id).toBe('replacement-model');
      expect(catalogOf(await joiner).models[0]?.id).toBe('replacement-model');
      expect(context.cached()).toBe(1);
    });
  });

  describe('two instances sharing one cache and one host', () => {
    function pair() {
      const context = setup();
      const second = createModelDiscovery({
        authority: context.authority.port,
        provider: context.fake.provider,
        cache: context.cache,
        clock: context.clock,
        freshForMilliseconds: freshFor,
        quotaStaleAfterMilliseconds: quotaStaleAfter,
      });
      return { context, a: context.discovery, b: second };
    }

    it('does not publish a pre-sign-out answer that completes after sign-in', async () => {
      const { context, a, b } = pair();
      const pending = a.read(context.connection, request);
      await settle();
      context.authority.set(
        context.connection.id,
        exampleDiscoverySnapshot(context.connection, { signedIn: false, epoch: 'epoch-2' }),
      );
      expect(await b.read(context.connection, request)).toEqual({
        ok: false,
        failure: 'signed-out',
      });
      context.authority.set(
        context.connection.id,
        exampleDiscoverySnapshot(context.connection, { epoch: 'epoch-3' }),
      );
      context.fake.respond(answer(['before-sign-out']));
      expect(await pending).toEqual({ ok: false, failure: 'scope-changed' });
      expect(context.cached()).toBe(0);
      const next = b.read(context.connection, request);
      await settle();
      expect(context.fake.calls).toHaveLength(2);
      context.fake.respond(answer(['after-sign-in']));
      expect(catalogOf(await next).models.map((model) => model.id)).toEqual(['after-sign-in']);
    });

    it('does not publish a pre-disconnect answer after another instance invalidates', async () => {
      const { context, a, b } = pair();
      const pending = a.read(context.connection, request);
      await settle();
      disconnect(context);
      b.invalidate({
        workspace: request.workspace,
        principal: request.principal,
        connectionId: context.connection.id,
      });
      context.fake.respond(answer(['pre-disconnect']));
      expect(await pending).toEqual({ ok: false, failure: 'scope-changed' });
      expect(context.cached()).toBe(0);
    });
  });

  it('never serves an entry fetched under another epoch, even under the same key', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer(['old-epoch-model'])));
    for (const [key, entry] of context.cache.entries()) {
      context.cache.set(key, { ...entry, epoch: 'epoch-0' });
    }
    const next = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['current-epoch-model']));
    expect(catalogOf(await next).models.map((model) => model.id)).toEqual(['current-epoch-model']);
  });

  it('does not return rows fetched under another epoch as stale rows', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    for (const [key, entry] of context.cache.entries()) {
      context.cache.set(key, { ...entry, epoch: 'epoch-0' });
    }
    context.clock.advance(freshFor);
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.fake.fail(new DiscoveryFailure('unreachable'));
    expect(await pending).toEqual({ ok: false, failure: 'unreachable' });
  });

  it('treats a snapshot without an epoch as unavailable authority', async () => {
    const context = setup();
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { epoch: '' }),
    );
    expect(await context.discovery.read(context.connection, request)).toEqual({
      ok: false,
      failure: 'authority-unavailable',
    });
  });

  it('drops cached rows on invalidate', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    context.discovery.invalidate({
      workspace: request.workspace,
      principal: request.principal,
      connectionId: context.connection.id,
    });
    expect(context.cached()).toBe(0);
  });

  it('keeps an invalidation of one scope from touching another', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    context.discovery.invalidate({
      workspace: request.workspace,
      principal: 'user-2',
      connectionId: context.connection.id,
    });
    expect(context.cached()).toBe(1);
  });

  it('publishes nothing when authority is unreachable at completion', async () => {
    const context = setup();
    let lookups = 0;
    const discovery = createModelDiscovery({
      authority: {
        lookup: async (lookupRequest, connectionId) => {
          lookups += 1;
          if (lookups > 1) throw new Error(secret);
          return context.authority.port.lookup(lookupRequest, connectionId);
        },
      },
      provider: context.fake.provider,
      cache: context.cache,
      clock: context.clock,
      freshForMilliseconds: freshFor,
      quotaStaleAfterMilliseconds: quotaStaleAfter,
    });
    const pending = discovery.read(context.connection, request);
    await settle();
    context.fake.respond(answer());
    const result = await pending;
    expect(result).toEqual({ ok: false, failure: 'authority-unavailable' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(context.cached()).toBe(0);
  });

  it('does not share a flight with a reader whose own completion check fails', async () => {
    const context = setup();
    const first = context.discovery.read(context.connection, request);
    const second = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(1);
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { memberOfWorkspace: false }),
    );
    context.fake.respond(answer(['shared-model']));
    for (const result of await Promise.all([first, second])) {
      expect(result).toEqual({ ok: false, failure: 'refused', reason: 'not-a-member' });
    }
    expect(context.cached()).toBe(0);
  });

  it('refuses an unknown connection and a foreign workspace before calling the provider', async () => {
    const context = setup();
    expect(await context.discovery.read(exampleConnection({ id: 'unknown' }), request)).toEqual({
      ok: false,
      failure: 'refused',
      reason: 'unknown-connection',
    });
    expect(
      await context.discovery.read(context.connection, { ...request, workspace: 'workspace-2' }),
    ).toEqual({ ok: false, failure: 'refused', reason: 'foreign-workspace' });
    expect(context.fake.calls).toHaveLength(0);
  });

  it('lets a caller with a wrong claim fail alone, without voiding a correct reader', async () => {
    const context = setup();
    const correct = context.discovery.read(context.connection, request);
    await settle();
    const stale = { ...context.connection, revision: 0 };
    expect(await context.discovery.read(stale, request)).toEqual({
      ok: false,
      failure: 'refused',
      reason: 'stale-revision',
    });
    expect(
      await context.discovery.read(context.connection, { ...request, deployment: 'elsewhere' }),
    ).toEqual({ ok: false, failure: 'refused', reason: 'audience-mismatch' });
    context.fake.respond(answer());
    expect(catalogOf(await correct).models).toHaveLength(1);
    expect(context.cached()).toBe(1);
    expect(await context.discovery.read(stale, request)).toMatchObject({ ok: false });
    expect(context.cached()).toBe(1);
  });

  it('refuses a descriptor that differs from the host canonical one', async () => {
    const context = setup();
    const claim = { ...context.connection, billing: 'plan', auth: 'plan' } as ModelConnection;
    expect(await context.discovery.read(claim, request)).toEqual({
      ok: false,
      failure: 'refused',
      reason: 'connection-mismatch',
    });
  });

  it('snapshots the caller-owned inputs before the first await', async () => {
    const context = setup();
    const mutable = { ...context.connection };
    const mutableRequest = { ...request };
    const pending = context.discovery.read(mutable, mutableRequest);
    (mutable as { id: string }).id = 'other';
    mutableRequest.principal = 'someone-else';
    await settle();
    context.fake.respond(answer());
    expect(catalogOf(await pending).models).toHaveLength(1);
    expect(context.fake.calls[0]?.request.principal).toBe('user-1');
  });
});

describe('coalescing and cache keys (AC3)', () => {
  it('shares one provider request between two simultaneous readers in one scope', async () => {
    const context = setup();
    const first = context.discovery.read(context.connection, request);
    const second = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(1);
    context.fake.respond(answer(['model-a', 'model-b']));
    const results = await Promise.all([first, second]);
    for (const result of results) {
      expect(catalogOf(result).models.map((model) => model.id)).toEqual(['model-a', 'model-b']);
    }
    expect(context.fake.calls).toHaveLength(1);
  });

  it('serves a repeat read from the cache until it is no longer fresh', async () => {
    const context = setup();
    catalogOf(await readOnce(context, answer()));
    context.clock.advance(freshFor - 1);
    catalogOf(await context.discovery.read(context.connection, request));
    expect(context.fake.calls).toHaveLength(1);
    context.clock.advance(1);
    const refresh = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['model-c']));
    expect(catalogOf(await refresh).models.map((model) => model.id)).toEqual(['model-c']);
  });

  it('starts a new request for a reader that arrives after the first settled', async () => {
    const context = setup({ freshForMilliseconds: 0 });
    catalogOf(await readOnce(context, answer()));
    const next = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer());
    catalogOf(await next);
  });

  const parts: readonly (readonly [
    string,
    (connection: ModelConnection) => {
      readonly connection: ModelConnection;
      readonly snapshot: Partial<DiscoverySnapshot>;
    },
  ])[] = [
    ['provider account', (connection) => ({ connection, snapshot: { accountId: 'account-2' } })],
    [
      'connection revision',
      (connection) => ({ connection: { ...connection, revision: 2 }, snapshot: {} }),
    ],
    ['runtime version', (connection) => ({ connection, snapshot: { runtimeVersion: '2.0.0' } })],
    [
      'billing source',
      (connection) => ({
        connection: { ...connection, billing: 'plan', auth: 'plan' },
        snapshot: {},
      }),
    ],
    [
      'owner',
      (connection) => ({
        connection: { ...connection, owner: 'installation', ownerId: request.workspace },
        snapshot: {},
      }),
    ],
    [
      'owner identity',
      (connection) => ({ connection: { ...connection, ownerId: 'organization-2' }, snapshot: {} }),
    ],
  ];

  it.each(parts)(
    'never shares a request or an entry across a different %s',
    async (_name, change) => {
      const base = exampleConnection({
        id: 'connection-1',
        owner: 'organization',
        ownerId: 'organization-1',
      });
      const grants = { grantedOrganizations: ['organization-1', 'organization-2'] };
      const context = setup({ connection: base });
      context.authority.set(base.id, exampleDiscoverySnapshot(base, grants));
      const first = context.discovery.read(base, request);
      await settle();
      const changed = change(base);
      context.authority.set(
        base.id,
        exampleDiscoverySnapshot(changed.connection, { ...grants, ...changed.snapshot }),
      );
      const second = context.discovery.read(changed.connection, request);
      await settle();
      expect(context.fake.calls).toHaveLength(2);
      context.fake.respond(answer(['shared-name'], {}, ['first']));
      context.fake.respond(answer(['shared-name'], {}, ['second']));
      const [oldResult, newResult] = await Promise.all([first, second]);
      expect(oldResult.ok).toBe(false);
      expect(catalogOf(newResult).models).toEqual([
        { id: 'shared-name', capabilities: ['second'] },
      ]);
      expect(context.cached()).toBe(1);
      // Reading the old description again never returns the new description's rows.
      context.authority.set(base.id, exampleDiscoverySnapshot(base, grants));
      const again = context.discovery.read(base, request);
      await settle();
      context.fake.respond(answer(['shared-name'], {}, ['third']));
      expect(catalogOf(await again).models[0]?.capabilities).toEqual(['third']);
    },
  );

  it('never shares a request across the owner kind alone', async () => {
    const asOrganization = exampleConnection({
      id: 'connection-1',
      owner: 'organization',
      ownerId: request.workspace,
    });
    const asInstallation = { ...asOrganization, owner: 'installation' } as ModelConnection;
    const context = setup({ connection: asOrganization });
    const grants = { grantedOrganizations: [request.workspace] };
    context.authority.set(asOrganization.id, exampleDiscoverySnapshot(asOrganization, grants));
    const first = context.discovery.read(asOrganization, request);
    await settle();
    context.authority.set(asOrganization.id, exampleDiscoverySnapshot(asInstallation, grants));
    const second = context.discovery.read(asInstallation, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer());
    context.fake.respond(answer());
    await Promise.all([first, second]);
  });

  it('retires the entries of an older key, so switching back reads the provider again', async () => {
    const context = setup({ freshForMilliseconds: 10 * 60_000 });
    catalogOf(await readOnce(context, answer(['account-one-model'])));
    context.authority.set(
      context.connection.id,
      exampleDiscoverySnapshot(context.connection, { accountId: 'account-2' }),
    );
    const second = context.discovery.read(context.connection, request);
    await settle();
    context.fake.respond(answer(['account-two-model']));
    catalogOf(await second);
    expect(context.cached()).toBe(1);
    context.authority.set(context.connection.id, exampleDiscoverySnapshot(context.connection));
    const third = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(3);
    context.fake.respond(answer(['account-one-again']));
    expect(catalogOf(await third).models.map((model) => model.id)).toEqual(['account-one-again']);
  });

  it('keeps a voided flight from unregistering the flight that replaced it', async () => {
    const context = setup();
    const scope = {
      workspace: request.workspace,
      principal: request.principal,
      connectionId: context.connection.id,
    };
    const old = context.discovery.read(context.connection, request);
    await settle();
    context.discovery.invalidate(scope);
    const replacement = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.fail(new DiscoveryFailure('unreachable'));
    expect(await old).toEqual({ ok: false, failure: 'unreachable' });
    const joiner = context.discovery.read(context.connection, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['new-model']));
    expect(catalogOf(await replacement).models.map((model) => model.id)).toEqual(['new-model']);
    expect(catalogOf(await joiner).models.map((model) => model.id)).toEqual(['new-model']);
  });

  it('never shares a request or an entry between two connections that differ only by ID', async () => {
    const one = exampleConnection({ id: 'connection-1' });
    const two = exampleConnection({ id: 'connection-2' });
    const context = setup({ connection: one });
    context.authority.set(two.id, exampleDiscoverySnapshot(two));
    const first = context.discovery.read(one, request);
    const second = context.discovery.read(two, request);
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['shared-name'], {}, ['one']));
    context.fake.respond(answer(['shared-name'], {}, ['two']));
    expect(catalogOf(await first).models[0]?.capabilities).toEqual(['one']);
    expect(catalogOf(await second).models[0]?.capabilities).toEqual(['two']);
    expect(context.cached()).toBe(2);
  });

  it('never shares a request between two workspaces that reuse one connection ID', async () => {
    const context = setup();
    const inWorkspace = (workspace: string): ModelConnection =>
      exampleConnection({ id: 'connection-1', workspace });
    const discovery = createModelDiscovery({
      authority: {
        lookup: async (lookupRequest) =>
          exampleDiscoverySnapshot(inWorkspace(lookupRequest.workspace)),
      },
      provider: context.fake.provider,
      cache: context.cache,
      clock: context.clock,
      freshForMilliseconds: freshFor,
      quotaStaleAfterMilliseconds: quotaStaleAfter,
    });
    // Both workspaces share the connection ID, account, revision and billing: only the workspace differs.
    const first = discovery.read(inWorkspace('workspace-1'), request);
    const second = discovery.read(inWorkspace('workspace-2'), {
      ...request,
      workspace: 'workspace-2',
    });
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer());
    context.fake.respond(answer());
    catalogOf(await first);
    catalogOf(await second);
    expect(context.cached()).toBe(2);
  });

  it('keys readers of the same connection by principal and workspace', async () => {
    const organizationConnection = exampleConnection({
      id: 'connection-1',
      owner: 'organization',
      ownerId: 'organization-1',
    });
    const context = setup({ connection: organizationConnection });
    context.authority.set(
      organizationConnection.id,
      exampleDiscoverySnapshot(organizationConnection, {
        grantedOrganizations: ['organization-1'],
      }),
    );
    const first = context.discovery.read(organizationConnection, request);
    const second = context.discovery.read(organizationConnection, {
      ...request,
      principal: 'user-2',
    });
    await settle();
    expect(context.fake.calls).toHaveLength(2);
    context.fake.respond(answer(['shared-name'], {}, ['one']));
    context.fake.respond(answer(['shared-name'], {}, ['two']));
    expect(catalogOf(await first).models[0]?.capabilities).toEqual(['one']);
    expect(catalogOf(await second).models[0]?.capabilities).toEqual(['two']);
    expect(context.cached()).toBe(2);
  });

  it('yields a typed failure for malformed data, with paths and no values', async () => {
    const context = setup();
    const result = await readOnce(context, {
      models: [{ id: secret }, { id: 'a', free: true }],
      health: 'sparkling',
    });
    expect(result).toMatchObject({ ok: false, failure: 'malformed-response' });
    if (result.ok) return;
    expect(result.issues?.map((issue) => issue.code)).toContain('raw-secret');
    expect(JSON.stringify(result)).not.toContain('0123456789');
    expect(context.cached()).toBe(0);
  });

  it('yields a typed failure for a truncated answer', async () => {
    const context = setup();
    const result = await readOnce(context, { models: [{ id: 'a' }, null] });
    expect(result).toMatchObject({ ok: false, failure: 'malformed-response' });
    expect(context.cached()).toBe(0);
  });

  it('never echoes a provider message', async () => {
    const context = setup();
    const pending = context.discovery.read(context.connection, request);
    await settle();
    context.fake.fail(new Error(`token ${secret}`));
    const result = await pending;
    expect(result).toEqual({ ok: false, failure: 'unreachable' });
    expect(JSON.stringify(result)).not.toContain('0123456789');
  });

  it('reports health separately from the model list', async () => {
    const context = setup();
    const catalog = catalogOf(
      await readOnce(context, { models: [{ id: 'a' }], health: 'unavailable' }),
    );
    expect(catalog.models.map((model) => model.id)).toEqual(['a']);
    expect(catalog.health).toEqual({ status: 'unavailable', observedAt: context.clock.now() });
    expect(catalog.available).toBe(false);
  });
});

describe('classifyDiscoveryFailure', () => {
  it.each<[unknown, DiscoveryProviderFailureCode]>([
    [new DiscoveryFailure('signed-out'), 'signed-out'],
    [new ProviderFailure('reauthorize'), 'reauthorize'],
    [new ProviderFailure('operation-denied'), 'reauthorize'],
    [new ProviderFailure('runtime-unavailable'), 'deployment-unavailable'],
    [new ProviderFailure('quota-exhausted'), 'quota-exhausted'],
    [new ProviderFailure('account-changed'), 'reauthorize'],
    [{ code: 'malformed-response' }, 'unreachable'],
    [{ code: 'refused' }, 'unreachable'],
    [new ProviderFailure('transient'), 'unreachable'],
    [new ProviderFailure('uncertain-completion'), 'unreachable'],
    [{ code: 'deployment-unavailable' }, 'deployment-unavailable'],
    [{ code: 'bogus' }, 'unreachable'],
    [Object.create({ code: 'signed-out' }), 'unreachable'],
    [new Error('anything'), 'unreachable'],
    [null, 'unreachable'],
  ])('maps %p to %s', (error, code) => {
    expect(classifyDiscoveryFailure(error)).toBe(code);
  });
});
