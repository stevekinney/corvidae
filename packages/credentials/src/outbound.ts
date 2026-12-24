/**
 * Outbound provider credentials: the secrets a trusted adapter holds to call a provider on behalf
 * of an owner, as opposed to the machine keys `./api-keys` issues to callers. The secret is handed
 * only to the adapter's `refresh` and to the caller's `use` callback; no result, error or
 * descriptor carries it.
 */

/** Names one connection. Every field is required and compared exactly; there is no fallback. */
export type OutboundScope = {
  /** Whose connection it is. */
  ownerId: string;
  /** The workspace. */
  workspaceId: string;
  /** The provider. */
  provider: string;
  /** Which of the owner's connections. */
  connectionId: string;
};

/** What the host's authority says is granted now: the scope it covers, or `null` for none. */
export type OutboundGrant = OutboundScope;

/** Secret material for one connection. Never returned, logged or placed in an error. */
export type OutboundMaterial = {
  /** The bearer value handed to `use`. */
  secret: string;
  /** What `refresh` renews with. Without it, expired material needs a new authorization. */
  refreshSecret?: string;
  /** Epoch milliseconds at which `secret` stops being valid. Absent means it does not expire. */
  expiresAt?: number;
};

/** Why an outbound call did not succeed. */
export type OutboundFailureCode =
  | 'not-found'
  | 'forbidden'
  | 'revoked'
  | 'expired-reauthorize'
  | 'provider-rejected'
  | 'store-unavailable'
  | 'conflict-lost';

/** A sanitized failure. `retryable` is true only where trying the same call again can succeed. */
export type OutboundFailure = {
  /** Tells a failure from a success. */
  ok: false;
  /** Why it failed. */
  code: OutboundFailureCode;
  /** Whether the same call may succeed later. */
  retryable: boolean;
};
/** A value, or a sanitized failure. */
export type OutboundResult<Value> = { ok: true; value: Value } | OutboundFailure;

/** Metadata about a connection, safe to serialize. The revision is opaque. */
export type OutboundStatus = {
  /** Whether the connection can be used. */
  state: 'active' | 'revoked';
  /** Changes with every write. */
  revision: string;
  /** Epoch milliseconds at which the secret expires. */
  expiresAt?: number;
};

/** The host's conditional store, shaped like the chatgpt-sign-in `CredentialStore` read and write. */
export type OutboundCredentialStore = {
  /** The value and revision under a key, or `undefined`. */
  read(key: string): Promise<{ value: unknown; revision: string } | undefined>;
  /** Compare-and-set: `expectedRevision` is `undefined` for a key that must not exist yet. */
  write(
    key: string,
    value: unknown,
    expectedRevision: string | undefined,
  ): Promise<{ ok: true; revision: string } | { ok: false; reason: 'conflict' }>;
};

/** Options of the outbound credential service. */
export type OutboundCredentialOptions = {
  /** Where connections are kept. */
  store: OutboundCredentialStore;
  /**
   * Returns the current grant for a scope, or `null`. Before each provider-facing action
   * (`refresh`, the renewal write and `use`) the package re-reads the record, then calls this as
   * the last await before the action starts.
   */
  resolveGrant: (scope: OutboundScope) => Promise<OutboundGrant | null>;
  /**
   * The trusted provider adapter's renewal. Throw `ReauthorizeRequired` when the provider says the
   * authorization is gone; any other throw is a provider rejection.
   */
  refresh?: (current: OutboundMaterial, scope: OutboundScope) => Promise<OutboundMaterial>;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /** Material expiring within this many milliseconds is renewed first. Defaults to one minute. */
  refreshSkewMilliseconds?: number;
};

/** Thrown by a `refresh` implementation when the user must authorize again. */
export class ReauthorizeRequired extends Error {
  constructor() {
    super('The provider requires a new authorization.');
    this.name = 'ReauthorizeRequired';
  }
}

type StoredRecord = { kind: 'active'; material: OutboundMaterial } | { kind: 'revoked' };

const attemptLimit = 3;
const defaultSkew = 60_000;

const fail = (code: OutboundFailureCode, retryable = false): OutboundFailure => ({
  ok: false,
  code,
  retryable,
});
const storeUnavailable = () => fail('store-unavailable', true);
const conflictLost = () => fail('conflict-lost', true);

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const fieldsOf = <Key extends string>(value: unknown): Partial<Record<Key, unknown>> | null =>
  typeof value === 'object' && value !== null ? value : null;

function parseScope(value: unknown): OutboundScope | null {
  const fields = fieldsOf<keyof OutboundScope>(value);
  if (!fields) return null;
  const { ownerId, workspaceId, provider, connectionId } = fields;
  if (![ownerId, workspaceId, provider, connectionId].every(isText)) return null;
  return { ownerId, workspaceId, provider, connectionId } as OutboundScope;
}

function parseMaterial(value: unknown): OutboundMaterial | null {
  const fields = fieldsOf<keyof OutboundMaterial>(value);
  if (!fields || !isText(fields.secret)) return null;
  const { refreshSecret, expiresAt } = fields;
  if (refreshSecret !== undefined && !isText(refreshSecret)) return null;
  if (expiresAt !== undefined && !Number.isFinite(expiresAt)) return null;
  return {
    secret: fields.secret,
    ...(refreshSecret === undefined ? {} : { refreshSecret }),
    ...(expiresAt === undefined ? {} : { expiresAt: expiresAt as number }),
  };
}

/** A malformed record is `null`. A tombstone wins over any material it still carries. */
function parseRecord(value: unknown): StoredRecord | null {
  const fields = fieldsOf<'version' | 'state' | 'material' | 'revokedAt'>(value);
  if (!fields || fields.version !== 1) return null;
  if (fields.state === 'revoked' || 'revokedAt' in fields) return { kind: 'revoked' };
  if (fields.state !== 'active') return null;
  const material = parseMaterial(fields.material);
  return material ? { kind: 'active', material } : null;
}

const sameScope = (left: OutboundScope, right: OutboundScope) =>
  left.ownerId === right.ownerId &&
  left.workspaceId === right.workspaceId &&
  left.provider === right.provider &&
  left.connectionId === right.connectionId;

const storageKey = (scope: OutboundScope) =>
  ['outbound-credentials', scope.ownerId, scope.workspaceId, scope.provider, scope.connectionId]
    .map(encodeURIComponent)
    .join(':');

/** Creates the credential operations a trusted provider adapter calls. */
export function createOutboundCredentials(options: OutboundCredentialOptions) {
  const { store, resolveGrant, refresh } = options;
  const now = options.now ?? Date.now;
  const skew = options.refreshSkewMilliseconds ?? defaultSkew;

  /** Fails closed: a missing grant, another scope or a throwing authority all deny. */
  async function granted(scope: OutboundScope): Promise<boolean> {
    try {
      const grant = await resolveGrant({ ...scope });
      return grant !== null && parseScope(grant) !== null && sameScope(grant, scope);
    } catch {
      return false;
    }
  }

  type Loaded =
    | { ok: true; revision: string | undefined; record: StoredRecord | null; present: boolean }
    | OutboundFailure;

  async function load(key: string): Promise<Loaded> {
    try {
      const stored = await store.read(key);
      if (!stored) return { ok: true, revision: undefined, record: null, present: false };
      return {
        ok: true,
        revision: stored.revision,
        record: parseRecord(stored.value),
        present: true,
      };
    } catch {
      return storeUnavailable();
    }
  }

  type Written = { ok: true; revision: string } | { ok: false; conflict: boolean };

  async function put(key: string, value: unknown, expected: string | undefined): Promise<Written> {
    try {
      const result = await store.write(key, value, expected);
      return result.ok ? result : { ok: false, conflict: true };
    } catch {
      return { ok: false, conflict: false };
    }
  }

  const isStale = (material: OutboundMaterial) =>
    material.expiresAt !== undefined && material.expiresAt - skew <= now();

  /** Where a record that cannot be used ends the call, or `null` when it can be used. */
  function unusable(loaded: Loaded & { ok: true }): OutboundFailure | null {
    if (!loaded.present) return fail('not-found');
    if (!loaded.record) return fail('not-found');
    if (loaded.record.kind === 'revoked') return fail('revoked');
    return null;
  }

  /** Reads the record again: the same revision, a moved one, or why the record cannot be used. */
  async function confirm(key: string, revision: string | undefined) {
    const loaded = await load(key);
    if (!loaded.ok) return loaded;
    const blocked = unusable(loaded);
    if (blocked) return blocked;
    return loaded.revision === revision ? ('same' as const) : ('moved' as const);
  }

  type Gated<Value> =
    { ran: true; value: Value } | { ran: false; outcome: OutboundFailure | 'moved' };

  /**
   * The one gate in front of every provider-facing action (`refresh`, the renewal write and
   * `use`): re-read the record at the revision the action depends on, check the grant, then start
   * the action. The grant check is the last await before the action. A revoke that commits during
   * that check is ordered after the action.
   */
  async function gate<Value>(
    key: string,
    scope: OutboundScope,
    revision: string | undefined,
    action: () => Promise<Value>,
  ): Promise<Gated<Value>> {
    const confirmed = await confirm(key, revision);
    if (confirmed !== 'same') return { ran: false, outcome: confirmed };
    if (!(await granted(scope))) return { ran: false, outcome: fail('forbidden') };
    return { ran: true, value: await action() };
  }

  async function dispatch<Value>(
    material: OutboundMaterial,
    revision: string | undefined,
    key: string,
    scope: OutboundScope,
    use: (secret: string) => Promise<Value>,
  ): Promise<OutboundResult<Value> | 'moved'> {
    try {
      const gated = await gate(key, scope, revision, () => use(material.secret));
      return gated.ran ? { ok: true, value: gated.value } : gated.outcome;
    } catch {
      return fail('provider-rejected');
    }
  }

  type Renewal =
    | { kind: 'material'; material: OutboundMaterial; revision: string | undefined }
    | { kind: 'failure'; failure: OutboundFailure }
    | { kind: 'retry' };

  /** One in-flight renewal per connection and revision, so overlapping calls share one refresh. */
  const renewals = new Map<string, Promise<Renewal>>();

  /** Renews stale material, or adopts the winner of a lost race. */
  async function renew(
    key: string,
    scope: OutboundScope,
    revision: string | undefined,
    current: OutboundMaterial,
  ): Promise<Renewal> {
    const failure = (value: OutboundFailure): Renewal => ({ kind: 'failure', failure: value });

    let next: OutboundMaterial | null;
    try {
      const refreshed = await gate(key, scope, revision, () =>
        Promise.resolve(refresh?.({ ...current }, { ...scope })),
      );
      if (!refreshed.ran)
        return refreshed.outcome === 'moved' ? { kind: 'retry' } : failure(refreshed.outcome);
      next = parseMaterial(refreshed.value);
    } catch (error) {
      return failure(
        error instanceof ReauthorizeRequired
          ? fail('expired-reauthorize')
          : fail('provider-rejected'),
      );
    }
    if (!next) return failure(fail('provider-rejected'));

    const record = { version: 1, state: 'active', material: next, savedAt: now() };
    const gated = await gate(key, scope, revision, () => put(key, record, revision));
    if (!gated.ran && gated.outcome !== 'moved') return failure(gated.outcome);
    const written: Written = gated.ran ? gated.value : { ok: false, conflict: true };
    if (written.ok) return { kind: 'material', material: next, revision: written.revision };
    if (!written.conflict) return failure(storeUnavailable());

    // Another writer moved the record first. Adopt its result only when it is still usable.
    const winner = await load(key);
    if (!winner.ok) return failure(winner);
    const lost = unusable(winner);
    if (lost) return failure(lost);
    const adopted = (winner.record as { kind: 'active'; material: OutboundMaterial }).material;
    if (isStale(adopted)) return failure(conflictLost());
    return { kind: 'material', material: adopted, revision: winner.revision };
  }

  function sharedRenewal(
    key: string,
    scope: OutboundScope,
    revision: string | undefined,
    current: OutboundMaterial,
  ): Promise<Renewal> {
    const flight = `${key}|${revision ?? ''}`;
    const existing = renewals.get(flight);
    if (existing) return existing;
    const started = renew(key, scope, revision, current).finally(() => {
      if (renewals.get(flight) === started) renewals.delete(flight);
    });
    renewals.set(flight, started);
    return started;
  }

  /** Runs `use` with the secret of exactly this scope, renewing it first when it is stale. */
  async function withCredential<Value>(
    requested: OutboundScope,
    use: (secret: string) => Promise<Value>,
  ): Promise<OutboundResult<Value>> {
    const scope = parseScope(requested);
    if (!scope) return fail('forbidden');
    const key = storageKey(scope);

    for (let attempt = 0; attempt < attemptLimit; attempt += 1) {
      if (!(await granted(scope))) return fail('forbidden');
      const first = await load(key);
      if (!first.ok) return first;
      const blocked = unusable(first);
      if (blocked) return blocked;
      const current = (first.record as { kind: 'active'; material: OutboundMaterial }).material;

      let material = current;
      let revision = first.revision;
      if (isStale(current)) {
        if (current.refreshSecret === undefined || !refresh) {
          if (current.expiresAt !== undefined && current.expiresAt <= now())
            return fail('expired-reauthorize');
        } else {
          const renewal = await sharedRenewal(key, scope, first.revision, current);
          if (renewal.kind === 'retry') continue;
          if (renewal.kind === 'failure') return renewal.failure;
          ({ material, revision } = renewal);
        }
      }

      const result = await dispatch(material, revision, key, scope, use);
      if (result !== 'moved') return result;
    }
    return conflictLost();
  }

  /**
   * Stores material for a connection. A revoked connection stays revoked: `save` never writes over
   * a tombstone, so a stale caller cannot bring a revoked record back.
   */
  async function save(
    requested: OutboundScope,
    material: OutboundMaterial,
  ): Promise<OutboundResult<{ revision: string }>> {
    const scope = parseScope(requested);
    if (!scope) return fail('forbidden');
    const valid = parseMaterial(material);
    if (!valid) return fail('not-found');
    const key = storageKey(scope);
    for (let attempt = 0; attempt < attemptLimit; attempt += 1) {
      if (!(await granted(scope))) return fail('forbidden');
      const loaded = await load(key);
      if (!loaded.ok) return loaded;
      if (loaded.record?.kind === 'revoked') return fail('revoked');
      if (!(await granted(scope))) return fail('forbidden');
      const written = await put(
        key,
        { version: 1, state: 'active', material: valid, savedAt: now() },
        loaded.revision,
      );
      if (written.ok) return { ok: true, value: { revision: written.revision } };
      if (!written.conflict) return storeUnavailable();
    }
    return conflictLost();
  }

  /**
   * Writes a tombstone at a new revision, after checking the grant. A restart reads the tombstone,
   * and a write conditioned on an older revision fails.
   */
  async function revoke(requested: OutboundScope): Promise<OutboundResult<{ revision: string }>> {
    const scope = parseScope(requested);
    if (!scope || !(await granted(scope))) return fail('forbidden');
    const key = storageKey(scope);
    for (let attempt = 0; attempt < attemptLimit; attempt += 1) {
      const loaded = await load(key);
      if (!loaded.ok) return loaded;
      const written = await put(
        key,
        { version: 1, state: 'revoked', revokedAt: now() },
        loaded.revision,
      );
      if (written.ok) return { ok: true, value: { revision: written.revision } };
      if (!written.conflict) return storeUnavailable();
    }
    return conflictLost();
  }

  /** Metadata for a connection: its state, opaque revision and expiry. Never the secret. */
  async function status(requested: OutboundScope): Promise<OutboundResult<OutboundStatus>> {
    const scope = parseScope(requested);
    if (!scope || !(await granted(scope))) return fail('forbidden');
    const loaded = await load(storageKey(scope));
    if (!loaded.ok) return loaded;
    const blocked = unusable(loaded);
    if (blocked && blocked.code !== 'revoked') return blocked;
    const revision = loaded.revision as string;
    if (blocked) return { ok: true, value: { state: 'revoked', revision } };
    const { material } = loaded.record as { kind: 'active'; material: OutboundMaterial };
    return {
      ok: true,
      value: {
        state: 'active',
        revision,
        ...(material.expiresAt === undefined ? {} : { expiresAt: material.expiresAt }),
      },
    };
  }

  return { withCredential, save, revoke, status };
}
