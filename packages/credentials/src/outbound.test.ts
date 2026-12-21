import { describe, expect, it } from 'bun:test';
import {
  createOutboundCredentials,
  ReauthorizeRequired,
  type OutboundCredentialStore,
  type OutboundGrant,
  type OutboundMaterial,
  type OutboundResult,
  type OutboundScope,
} from './outbound.ts';

const SENTINEL = 'sentinel-secret-value-7f3a';
const scope: OutboundScope = {
  ownerId: 'owner-1',
  workspaceId: 'workspace-1',
  provider: 'chatgpt',
  connectionId: 'connection-1',
};
const NOW = 1_000_000;

type Hooks = {
  afterRead?: (count: number) => Promise<void>;
  beforeWrite?: (count: number) => Promise<void>;
  failRead?: boolean;
  failWrite?: boolean;
};

/** An in-memory conditional store. Hooks run inline, so each interleaving is deterministic. */
function memoryStore(hooks: Hooks = {}) {
  const data = new Map<string, { value: unknown; revision: number }>();
  let counter = 0;
  let reads = 0;
  let writes = 0;
  const store: OutboundCredentialStore = {
    async read(key) {
      reads += 1;
      if (hooks.failRead) throw new Error(`store down ${SENTINEL}`);
      const entry = data.get(key);
      const result = entry
        ? { value: structuredClone(entry.value), revision: String(entry.revision) }
        : undefined;
      await hooks.afterRead?.(reads);
      return result;
    },
    async write(key, value, expectedRevision) {
      writes += 1;
      await hooks.beforeWrite?.(writes);
      if (hooks.failWrite) throw new Error(`store down ${SENTINEL}`);
      const entry = data.get(key);
      if ((entry ? String(entry.revision) : undefined) !== expectedRevision)
        return { ok: false, reason: 'conflict' };
      counter += 1;
      data.set(key, { value: structuredClone(value), revision: counter });
      return { ok: true, revision: String(counter) };
    },
  };
  return { store, data, hooks };
}

function setup(
  options: {
    hooks?: Hooks;
    grant?: () => Promise<OutboundGrant | null>;
    refresh?: (current: OutboundMaterial, scope: OutboundScope) => Promise<OutboundMaterial>;
    store?: ReturnType<typeof memoryStore>;
  } = {},
) {
  const backing = options.store ?? memoryStore(options.hooks);
  const calls = { refresh: 0, grant: 0 };
  const service = createOutboundCredentials({
    store: backing.store,
    resolveGrant: async () => {
      calls.grant += 1;
      return options.grant ? options.grant() : { ...scope };
    },
    refresh: async (current, requested) => {
      calls.refresh += 1;
      if (!options.refresh) throw new Error('no refresh expected');
      return options.refresh(current, requested);
    },
    now: () => NOW,
  });
  return { ...backing, service, calls };
}

const uses: string[] = [];
const use = async (secret: string) => {
  uses.push(secret);
  return `used:${secret}`;
};

async function seed(
  harness: ReturnType<typeof setup>,
  material: OutboundMaterial,
  target: OutboundScope = scope,
) {
  // A separate, always-granted service seeds the shared store, so denied-grant tests can seed too.
  const seeder = createOutboundCredentials({
    store: harness.store,
    resolveGrant: async (requested) => requested,
    now: () => NOW,
  });
  const result = await seeder.save(target, material);
  expect(result.ok).toBe(true);
}

const fresh = (secret = 'fresh'): OutboundMaterial => ({
  secret,
  refreshSecret: 'renew',
  expiresAt: NOW + 3_600_000,
});

describe('withCredential outcomes (AC1)', () => {
  it('uses fresh material without refreshing', async () => {
    uses.length = 0;
    const harness = setup();
    await seed(harness, fresh());
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: true, value: 'used:fresh' });
    expect(harness.calls.refresh).toBe(0);
  });

  it('refreshes expiring material and persists it', async () => {
    const harness = setup({
      refresh: async () => ({ secret: 'next', refreshSecret: 'renew-2', expiresAt: NOW + 10 ** 7 }),
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW + 1_000 });
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: true, value: 'used:next' });
    expect(harness.calls.refresh).toBe(1);
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: true,
      value: 'used:next',
    });
    expect(harness.calls.refresh).toBe(1);
  });

  it('refreshes expired material', async () => {
    const harness = setup({
      refresh: async () => ({ secret: 'next', expiresAt: NOW + 10 ** 7 }),
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: true,
      value: 'used:next',
    });
  });

  it('asks to reauthorize when expired material cannot renew', async () => {
    const harness = setup({
      refresh: async () => {
        throw new ReauthorizeRequired();
      },
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'expired-reauthorize',
      retryable: false,
    });
  });

  it('asks to reauthorize without calling the provider when expired with no renewal secret', async () => {
    const harness = setup();
    await seed(harness, { secret: 'old', expiresAt: NOW - 1 });
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'expired-reauthorize',
      retryable: false,
    });
    expect(harness.calls.refresh).toBe(0);
  });

  it('returns revoked after revoke, with zero provider calls', async () => {
    const harness = setup();
    await seed(harness, fresh());
    const revoked = await harness.service.revoke(scope);
    expect(revoked.ok).toBe(true);
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(harness.calls.refresh).toBe(0);
  });

  it('returns not-found for an unknown connection', async () => {
    const harness = setup();
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'not-found',
      retryable: false,
    });
  });

  it('save replaces material; the replacement is what the next call uses', async () => {
    uses.length = 0;
    const harness = setup();
    await seed(harness, fresh('first'));
    await seed(harness, fresh('second'));
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: true,
      value: 'used:second',
    });
  });

  it('reports an unavailable store as retryable on read and on write', async () => {
    const reading = setup({ hooks: { failRead: true } });
    expect(await reading.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'store-unavailable',
      retryable: true,
    });
    const hooks: Hooks = {};
    const writing = setup({
      hooks,
      refresh: async () => ({ secret: 'next', expiresAt: NOW + 10 ** 7 }),
    });
    await seed(writing, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    hooks.failWrite = true;
    expect(await writing.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'store-unavailable',
      retryable: true,
    });
  });

  it('maps a provider rejection to a non-retryable result', async () => {
    const harness = setup({
      refresh: async () => {
        throw new Error(`provider said no ${SENTINEL}`);
      },
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'provider-rejected',
      retryable: false,
    });
  });

  it('maps a failing operation to provider-rejected', async () => {
    const harness = setup();
    await seed(harness, fresh());
    const result = await harness.service.withCredential(scope, async () => {
      throw new Error('boom');
    });
    expect(result).toEqual({ ok: false, code: 'provider-rejected', retryable: false });
  });

  it.each([
    ['null grant', async () => null],
    ['another owner', async () => ({ ...scope, ownerId: 'other' })],
    ['another workspace', async () => ({ ...scope, workspaceId: 'other' })],
    ['another provider', async () => ({ ...scope, provider: 'other' })],
    ['another connection', async () => ({ ...scope, connectionId: 'other' })],
    [
      'a throwing authority',
      async () => {
        throw new Error('authority down');
      },
    ],
  ])('returns forbidden with zero provider calls for %s', async (_name, grant) => {
    uses.length = 0;
    const harness = setup({ grant });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'forbidden',
      retryable: false,
    });
    expect(harness.calls.refresh).toBe(0);
    expect(uses).toEqual([]);
  });

  it.each([
    ['empty owner', { ...scope, ownerId: '' }],
    ['missing connection', { ...scope, connectionId: undefined }],
    ['non-string provider', { ...scope, provider: 4 }],
    ['not an object', 'scope'],
  ])('rejects a malformed scope (%s) before any call', async (_name, bad) => {
    const harness = setup();
    const result = await harness.service.withCredential(bad as unknown as OutboundScope, use);
    expect(result).toEqual({ ok: false, code: 'forbidden', retryable: false });
    expect(harness.calls.grant).toBe(0);
  });

  it('never reads another connection to serve a scope', async () => {
    uses.length = 0;
    const harness = setup({
      refresh: async () => {
        throw new Error('rejected');
      },
    });
    await seed(harness, fresh('other-account'), { ...scope, connectionId: 'connection-2' });
    await seed(harness, { secret: 'mine', refreshSecret: 'renew', expiresAt: NOW - 1 });
    const result = await harness.service.withCredential(scope, use);
    expect(result.ok).toBe(false);
    expect(uses).toEqual([]);
  });

  it.each([
    ['not an object', 'text'],
    ['wrong version', { version: 2, state: 'active', material: { secret: 'x' } }],
    ['unknown state', { version: 1, state: 'weird' }],
    ['active without material', { version: 1, state: 'active' }],
    ['active with non-string secret', { version: 1, state: 'active', material: { secret: 4 } }],
    [
      'active with non-finite expiry',
      { version: 1, state: 'active', material: { secret: 'x', expiresAt: 'soon' } },
    ],
  ])(
    'treats a malformed record (%s) as unusable without calling the provider',
    async (_n, value) => {
      const harness = setup();
      await seed(harness, fresh());
      for (const entry of harness.data.values()) entry.value = value;
      expect(await harness.service.withCredential(scope, use)).toEqual({
        ok: false,
        code: 'not-found',
        retryable: false,
      });
      expect(harness.calls.refresh).toBe(0);
    },
  );

  it('treats a contradictory revoked record that still carries material as revoked', async () => {
    const harness = setup();
    await seed(harness, fresh());
    for (const entry of harness.data.values())
      entry.value = { version: 1, state: 'revoked', material: { secret: SENTINEL } };
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
  });
});

describe('concurrency (AC2)', () => {
  it('two clients refreshing one revision leave the winner in place; the loser adopts it', async () => {
    const store = memoryStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    const make = (name: string, wait: boolean) =>
      createOutboundCredentials({
        store: store.store,
        resolveGrant: async () => ({ ...scope }),
        refresh: async () => {
          started += 1;
          if (wait) await gate;
          return { secret: name, refreshSecret: 'renew', expiresAt: NOW + 10 ** 7 };
        },
        now: () => NOW,
      });
    const a = make('winner', false);
    const b = make('loser', true);
    await a.save(scope, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    const loser = b.withCredential(scope, use);
    // The loser has read the old revision and is inside its refresh. Let the winner finish.
    while (started < 1) await Promise.resolve();
    expect(await a.withCredential(scope, use)).toEqual({ ok: true, value: 'used:winner' });
    release();
    expect(await loser).toEqual({ ok: true, value: 'used:winner' });
    const again = await a.withCredential(scope, use);
    expect(again.ok).toBe(true);
    const stored = JSON.stringify([...store.data.values()]);
    expect(stored).toContain('winner');
    expect(stored).not.toContain('loser');
  });

  it('returns conflict-lost when the winner is itself already stale', async () => {
    const store = memoryStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started = 0;
    const loserService = createOutboundCredentials({
      store: store.store,
      resolveGrant: async () => ({ ...scope }),
      refresh: async () => {
        started += 1;
        await gate;
        return { secret: 'loser', expiresAt: NOW + 10 ** 7 };
      },
      now: () => NOW,
    });
    const other = createOutboundCredentials({
      store: store.store,
      resolveGrant: async () => ({ ...scope }),
      refresh: async () => ({ secret: 'short', refreshSecret: 'r', expiresAt: NOW + 1 }),
      now: () => NOW,
    });
    await other.save(scope, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    const loser = loserService.withCredential(scope, use);
    while (started < 1) await Promise.resolve();
    // The winner's write lands with a record that is already expiring.
    await other.save(scope, { secret: 'short', refreshSecret: 'r', expiresAt: NOW + 1 });
    release();
    expect(await loser).toEqual({ ok: false, code: 'conflict-lost', retryable: true });
    expect(JSON.stringify([...store.data.values()])).not.toContain('loser');
  });

  it('revoke between read and refresh gives revoked and no provider call after it', async () => {
    const store = memoryStore();
    let revoked = false;
    const harness = setup({
      store,
      refresh: async () => ({ secret: 'next', expiresAt: NOW + 10 ** 7 }),
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    store.hooks.afterRead = async () => {
      if (!revoked) {
        revoked = true;
        store.hooks.afterRead = undefined;
        await harness.service.revoke(scope);
      }
    };
    uses.length = 0;
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: false, code: 'revoked', retryable: false });
    expect(harness.calls.refresh).toBe(0);
    expect(uses).toEqual([]);
  });

  it('revoke between a fresh read and dispatch never reaches use', async () => {
    const store = memoryStore();
    const harness = setup({ store });
    await seed(harness, fresh());
    let revoked = false;
    store.hooks.afterRead = async () => {
      if (!revoked) {
        revoked = true;
        await harness.service.revoke(scope);
      }
    };
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(uses).toEqual([]);
  });

  it('rotate between refresh and write fails the write and stores no stale material', async () => {
    const store = memoryStore();
    const harness = setup({
      store,
      refresh: async () => ({ secret: 'stale-refresh', expiresAt: NOW + 10 ** 7 }),
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    store.hooks.beforeWrite = async () => {
      store.hooks.beforeWrite = undefined;
      await harness.service.save(scope, fresh('rotated'));
    };
    uses.length = 0;
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: true, value: 'used:rotated' });
    expect(uses).toEqual(['rotated']);
    expect(JSON.stringify([...store.data.values()])).not.toContain('stale-refresh');
  });

  it('revoke between refresh and write does not resurrect the record', async () => {
    const store = memoryStore();
    const harness = setup({
      store,
      refresh: async () => ({ secret: 'resurrect', expiresAt: NOW + 10 ** 7 }),
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    store.hooks.beforeWrite = async () => {
      store.hooks.beforeWrite = undefined;
      await harness.service.revoke(scope);
    };
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(uses).toEqual([]);
    expect(JSON.stringify([...store.data.values()])).not.toContain('resurrect');
  });

  it('grant removed between refresh and dispatch gives forbidden and never calls use', async () => {
    let granted = true;
    const harness = setup({
      grant: async () => (granted ? { ...scope } : null),
      refresh: async () => {
        granted = false;
        return { secret: 'next', expiresAt: NOW + 10 ** 7 };
      },
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'forbidden',
      retryable: false,
    });
    expect(uses).toEqual([]);
  });

  it('a failed write after refresh returns store-unavailable and does not use the new material', async () => {
    const hooks: Hooks = {};
    const harness = setup({
      hooks,
      refresh: async () => {
        hooks.failWrite = true;
        return { secret: 'unsaved', expiresAt: NOW + 10 ** 7 };
      },
    });
    await seed(harness, { secret: 'old', refreshSecret: 'renew', expiresAt: NOW - 1 });
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'store-unavailable',
      retryable: true,
    });
    expect(uses).toEqual([]);
  });

  it('a restart after revoke reads the tombstone; an older revision cannot write over it', async () => {
    const store = memoryStore();
    const first = setup({ store });
    await seed(first, fresh());
    const key = [...store.data.keys()][0] ?? '';
    const stale = await store.store.read(key);
    const staleRevision = stale?.revision;
    expect(staleRevision).toBeDefined();
    await first.service.revoke(scope);
    const restarted = setup({ store });
    expect(await restarted.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(await store.store.write(key, { version: 1 }, staleRevision)).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(store.data.has(key)).toBe(true);
  });

  it('revoke retries after the record moves under it and still lands the tombstone', async () => {
    const store = memoryStore();
    const harness = setup({ store });
    await seed(harness, fresh());
    store.hooks.afterRead = async () => {
      store.hooks.afterRead = undefined;
      await seed(harness, fresh('moved'));
    };
    const result = await harness.service.revoke(scope);
    expect(result.ok).toBe(true);
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
  });

  it('revoke reports an unavailable store', async () => {
    const hooks: Hooks = {};
    const harness = setup({ hooks });
    await seed(harness, fresh());
    hooks.failRead = true;
    expect(await harness.service.revoke(scope)).toEqual({
      ok: false,
      code: 'store-unavailable',
      retryable: true,
    });
  });
});

describe('secret handling (AC3)', () => {
  it('shows the sentinel only to refresh and use', async () => {
    const seen: string[] = [];
    const harness = setup({
      refresh: async (current) => {
        seen.push(`refresh:${current.secret}`);
        return { secret: SENTINEL, refreshSecret: SENTINEL, expiresAt: NOW + 10 ** 7 };
      },
    });
    await seed(harness, { secret: 'old', refreshSecret: SENTINEL, expiresAt: NOW - 1 });
    const result = await harness.service.withCredential(scope, async (secret) => {
      seen.push(`use:${secret}`);
      return 'done';
    });
    expect(result).toEqual({ ok: true, value: 'done' });
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
    expect(seen).toEqual(['refresh:old', `use:${SENTINEL}`]);
  });

  it('keeps the sentinel out of every failure result, including causes', async () => {
    const hooks: Hooks = {};
    const harness = setup({
      hooks,
      refresh: async () => {
        throw new Error(`rejected ${SENTINEL}`, { cause: new Error(SENTINEL) });
      },
    });
    await seed(harness, { secret: SENTINEL, refreshSecret: SENTINEL, expiresAt: NOW - 1 });
    const results: OutboundResult<unknown>[] = [
      await harness.service.withCredential(scope, use),
      await harness.service.withCredential(scope, async () => {
        throw new Error(SENTINEL, { cause: SENTINEL });
      }),
    ];
    hooks.failRead = true;
    results.push(await harness.service.withCredential(scope, use));
    results.push(await harness.service.revoke(scope));
    for (const result of results) {
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      expect(Object.keys(result).toSorted()).toEqual(['code', 'ok', 'retryable']);
    }
  });

  it('status exposes metadata without any secret', async () => {
    const harness = setup();
    await seed(harness, { secret: SENTINEL, refreshSecret: SENTINEL, expiresAt: NOW + 5 });
    const status = await harness.service.status(scope);
    expect(status.ok).toBe(true);
    expect(JSON.stringify(status)).not.toContain(SENTINEL);
    expect(status).toMatchObject({ ok: true, value: { state: 'active', expiresAt: NOW + 5 } });
    await harness.service.revoke(scope);
    expect(await harness.service.status(scope)).toMatchObject({
      ok: true,
      value: { state: 'revoked' },
    });
  });
});

/** Lets every pending microtask run, so a barrier test needs no timer. */
async function settle() {
  for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
}

/** A second, always-granted service on the same store: the party that revokes or rotates. */
function peer(harness: ReturnType<typeof setup>) {
  return createOutboundCredentials({
    store: harness.store,
    resolveGrant: async (requested) => requested,
    now: () => NOW,
  });
}

describe('correction round 1', () => {
  const stale = (): OutboundMaterial => ({
    secret: 'old',
    refreshSecret: 'renew',
    expiresAt: NOW - 1,
  });

  it('save never writes over a tombstone it reads on the first attempt', async () => {
    const harness = setup();
    await seed(harness, fresh());
    await harness.service.revoke(scope);
    expect(await harness.service.save(scope, fresh('again'))).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(JSON.stringify([...harness.data.values()])).not.toContain('again');
  });

  it('save does not resurrect a revoke that lands between its read and its write', async () => {
    const store = memoryStore();
    const harness = setup({ store });
    await seed(harness, fresh());
    store.hooks.afterRead = async () => {
      store.hooks.afterRead = undefined;
      await peer(harness).revoke(scope);
    };
    expect(await harness.service.save(scope, fresh('resurrect'))).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(JSON.stringify([...store.data.values()])).not.toContain('resurrect');
  });

  // The gate runs before every provider-facing action: re-read the record, check the grant, act.
  // Stale path reads: 1 seed, 2 first read, 3 refresh gate, 4 write gate, 5 use gate.
  // Stale path grants: 1 first check, 2 refresh gate, 3 write gate, 4 use gate.
  // Fresh path reads: 1 seed, 2 first read, 3 use gate. Grants: 1 first check, 2 use gate.
  function gatedHarness(material: OutboundMaterial) {
    const store = memoryStore();
    const state = { denied: false, grantCalls: 0, denyGrantCall: 0 };
    const harness = setup({
      store,
      grant: async () => {
        state.grantCalls += 1;
        return state.denied || state.grantCalls === state.denyGrantCall ? null : { ...scope };
      },
      refresh: async () => ({ secret: 'next', expiresAt: NOW + 10 ** 7 }),
    });
    return { store, harness, state, material, seeded: seed(harness, material) };
  }

  it.each([
    ['refresh', 3],
    ['the write', 4],
    ['use', 5],
  ])(
    'a grant removed during the gate re-read before %s stops that action',
    async (name, readIndex) => {
      const { store, harness, state, seeded } = gatedHarness(stale());
      await seeded;
      const before = JSON.stringify([...store.data.values()]);
      store.hooks.afterRead = async (count) => {
        if (count === readIndex) state.denied = true;
      };
      uses.length = 0;
      expect(await harness.service.withCredential(scope, use)).toEqual({
        ok: false,
        code: 'forbidden',
        retryable: false,
      });
      expect(harness.calls.refresh).toBe(name === 'refresh' ? 0 : 1);
      expect(uses).toEqual([]);
      if (name !== 'use') expect(JSON.stringify([...store.data.values()])).toBe(before);
    },
  );

  it('a grant removed during the fresh path gate re-read stops use', async () => {
    const { store, harness, state, seeded } = gatedHarness(fresh());
    await seeded;
    store.hooks.afterRead = async (count) => {
      if (count === 3) state.denied = true;
    };
    uses.length = 0;
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: false, code: 'forbidden', retryable: false });
    expect(uses).toEqual([]);
  });

  it('a grant removed after refresh but before the write writes nothing and never uses', async () => {
    const { store, harness, state, seeded } = gatedHarness(stale());
    await seeded;
    const before = JSON.stringify([...store.data.values()]);
    state.denyGrantCall = 3;
    uses.length = 0;
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: false, code: 'forbidden', retryable: false });
    expect(harness.calls.refresh).toBe(1);
    expect(JSON.stringify([...store.data.values()])).toBe(before);
    expect(uses).toEqual([]);
  });

  it('a grant removed after the write but before use never calls use', async () => {
    const { harness, state, seeded } = gatedHarness(stale());
    await seeded;
    state.denyGrantCall = 4;
    uses.length = 0;
    const result = await harness.service.withCredential(scope, use);
    expect(result).toEqual({ ok: false, code: 'forbidden', retryable: false });
    expect(uses).toEqual([]);
  });

  it('a revoke between the first read and the refresh gate stops refresh', async () => {
    const { store, harness, seeded } = gatedHarness(stale());
    await seeded;
    let fired = false;
    store.hooks.afterRead = async (count) => {
      if (count === 2 && !fired) {
        fired = true;
        await peer(harness).revoke(scope);
      }
    };
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(harness.calls.refresh).toBe(0);
    expect(uses).toEqual([]);
  });

  it('a revoke during the write gate grant check fails the write and never reaches use', async () => {
    const { store, harness, seeded } = gatedHarness(stale());
    await seeded;
    let grants = 0;
    const revoker = peer(harness);
    const racing = setup({
      store,
      grant: async () => {
        grants += 1;
        if (grants === 3) await revoker.revoke(scope);
        return { ...scope };
      },
      refresh: async () => ({ secret: 'next', expiresAt: NOW + 10 ** 7 }),
    });
    uses.length = 0;
    expect(await racing.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
    expect(uses).toEqual([]);
    expect(JSON.stringify([...store.data.values()])).not.toContain('next');
  });

  it('a revoke that commits during the final grant check is ordered after the dispatch', async () => {
    const store = memoryStore();
    let grants = 0;
    let revoker: ReturnType<typeof peer> | undefined;
    const harness = setup({
      store,
      grant: async () => {
        grants += 1;
        if (grants === 2) await revoker?.revoke(scope);
        return { ...scope };
      },
    });
    revoker = peer(harness);
    await seed(harness, fresh());
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: true,
      value: 'used:fresh',
    });
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
  });

  it('revoke needs a grant and writes nothing without one', async () => {
    const harness = setup({ grant: async () => null });
    await seed(harness, fresh());
    const before = JSON.stringify([...harness.data.values()]);
    expect(await harness.service.revoke(scope)).toEqual({
      ok: false,
      code: 'forbidden',
      retryable: false,
    });
    expect(JSON.stringify([...harness.data.values()])).toBe(before);
  });

  it('overlapping calls on one instance share one refresh', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const harness = setup({
      refresh: async () => {
        await gate;
        return { secret: 'next', expiresAt: NOW + 10 ** 7 };
      },
    });
    await seed(harness, stale());
    uses.length = 0;
    const first = harness.service.withCredential(scope, use);
    const second = harness.service.withCredential(scope, use);
    await settle();
    release();
    expect(await first).toEqual({ ok: true, value: 'used:next' });
    expect(await second).toEqual({ ok: true, value: 'used:next' });
    expect(harness.calls.refresh).toBe(1);
  });

  it.each([
    ['undefined', undefined],
    ['a non-object', 'token'],
    ['a numeric secret', { secret: 4 }],
    ['an empty secret', { secret: '' }],
    ['a non-finite expiry', { secret: 'x', expiresAt: Number.NaN }],
  ])('treats malformed refresh output (%s) as a provider rejection', async (_name, output) => {
    const harness = setup({ refresh: async () => output as unknown as OutboundMaterial });
    await seed(harness, stale());
    uses.length = 0;
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'provider-rejected',
      retryable: false,
    });
    expect(uses).toEqual([]);
  });

  it('reads an active record that carries revokedAt as revoked', async () => {
    const harness = setup();
    await seed(harness, fresh());
    for (const entry of harness.data.values())
      entry.value = { version: 1, state: 'active', material: { secret: 'x' }, revokedAt: 1 };
    expect(await harness.service.withCredential(scope, use)).toEqual({
      ok: false,
      code: 'revoked',
      retryable: false,
    });
  });

  it.each([
    ['no secret', {}],
    ['a numeric secret', { secret: 4 }],
    ['a non-finite expiry', { secret: 'x', expiresAt: Number.POSITIVE_INFINITY }],
    ['a non-string renewal secret', { secret: 'x', refreshSecret: 3 }],
  ])('save returns a typed result for malformed material (%s)', async (_name, material) => {
    const harness = setup();
    const result = await harness.service.save(scope, material as unknown as OutboundMaterial);
    expect(result).toEqual({ ok: false, code: 'not-found', retryable: false });
    expect(harness.data.size).toBe(0);
  });
});
