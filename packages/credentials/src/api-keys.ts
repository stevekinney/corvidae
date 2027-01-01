import { storageConditionalBatch, storageGetMany, type Storage } from '@lostgradient/storage';
import { digestApiKey, findConstantTimeDigestMatch } from './api-key-verification.ts';

/** What may be shown about a key. It never includes the key. */
export type ApiKeyMetadata = {
  /** The key's public id. */
  id: string;
  /** The name a person gave it. */
  label: string;
  /** The workspace it works in. */
  workspaceId: string;
  /** The service account it acts as. */
  subject: string;
  /** What it may do. */
  scopes: string[];
  /** Epoch milliseconds after which it stops working. */
  expiresAt?: number;
  /** Epoch milliseconds at which it was revoked. */
  revokedAt?: number;
  /** Epoch milliseconds at which a rotated key stops working. */
  retiresAt?: number;
  /**
   * Epoch milliseconds of a recent successful `verify`, written at most once a minute and absent
   * when never used. Stored under its own key: revoke and rotate fence on the key record's bytes.
   */
  lastUsedAt?: number;
};

type Record = Omit<ApiKeyMetadata, 'lastUsedAt'> & { verifier: string };
/** What a service account may do now. */
export type ApiKeyAuthority = {
  /** The workspace. */
  workspaceId: string;
  /** The service account. */
  subject: string;
  /** Its current scopes. */
  scopes: readonly string[];
};
/** One change or read of keys that the host is asked to allow. */
export type ApiKeyManagementRequest = {
  /** What is being done. */
  action: 'issue' | 'list' | 'rotate' | 'revoke';
  /** The workspace concerned. */
  workspaceId: string;
  /** The service account concerned. */
  subject: string;
  /** The scopes concerned. */
  scopes: readonly string[];
};
/** Options of {@link createApiKeys}. */
export type ApiKeyOptions<Actor> = {
  /** Storage with atomic conditional batches. */
  storage: Storage;
  /** The account's current authority, or `null` when membership has ended. */
  resolveAuthority: (identity: {
    workspaceId: string;
    subject: string;
  }) => Promise<ApiKeyAuthority | null>;
  /** Whether `actor` may do this now. */
  authorizeManagement: (actor: Actor, request: ApiKeyManagementRequest) => Promise<boolean>;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const digest = async (secret: string) =>
  Array.from(await digestApiKey(secret), (byte) => byte.toString(16).padStart(2, '0')).join('');
const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
const recordKey = (id: string) => `api-keys:record:${id}`;
const indexKey = (workspaceId: string, subject: string, id: string) =>
  `api-keys:index:${encodeURIComponent(workspaceId)}:${encodeURIComponent(subject)}:${id}`;
/** Every ID this service issues. Any other text names no key, so the store is never asked for it. */
const issuedId = /^[0-9a-f]{64}$/;
const parseRecord = (raw: Uint8Array) => JSON.parse(decoder.decode(raw)) as Record;
const metadata = (
  { verifier: _verifier, ...value }: Record,
  lastUsedAt: number | undefined,
): ApiKeyMetadata => ({ ...value, ...(lastUsedAt === undefined ? {} : { lastUsedAt }) });
const lastUseKey = (id: string) => `api-keys:last-use:${id}`;
const lastUseWindow = 60_000;
/** A missing or malformed last-use value reads as never used. */
function parseLastUsedAt(bytes: Uint8Array | null): number | undefined {
  if (!bytes) return undefined;
  try {
    const { lastUsedAt } = JSON.parse(decoder.decode(bytes)) as { lastUsedAt?: unknown };
    return Number.isFinite(lastUsedAt) ? (lastUsedAt as number) : undefined;
  } catch {
    return undefined;
  }
}

/** A durable key service. All policy decisions are made by the host. */
export function createApiKeys<Actor>(options: ApiKeyOptions<Actor>) {
  const { storage, resolveAuthority, authorizeManagement } = options;
  const now = options.now ?? Date.now;
  if (
    !storage.capabilities().conditionalBatch ||
    !storage.capabilities().atomicBatch ||
    !storage.conditionalBatch
  )
    throw new TypeError('Atomic conditional storage is required');

  async function authorize(
    actor: Actor,
    action: ApiKeyManagementRequest['action'],
    target: { workspaceId: string; subject: string; scopes: readonly string[] },
  ) {
    const { workspaceId, subject, scopes } = target;
    if (!(await authorizeManagement(actor, { action, workspaceId, subject, scopes: [...scopes] })))
      throw new Error('Forbidden');
  }
  async function read(id: string) {
    const raw = await storage.get(recordKey(id));
    return raw ? { raw, record: parseRecord(raw) } : null;
  }
  /** The key `id` of this owner, or `null` alike for another owner's key and an ID of no key. */
  async function readOwned(target: { workspaceId: string; subject: string; id: string }) {
    const found = issuedId.test(target.id) ? await read(target.id) : null;
    if (!found || found.record.workspaceId !== target.workspaceId) return null;
    return found.record.subject === target.subject ? found : null;
  }
  async function readLastUsedAt(id: string) {
    // Last use is telemetry: failing to read it must not fail the inventory.
    try {
      return parseLastUsedAt(await storage.get(lastUseKey(id)));
    } catch {
      return undefined;
    }
  }
  /** The last use of each of `ids`, in order. */
  async function readLastUses(ids: string[]) {
    try {
      const stored = await storageGetMany(storage, ids.map(lastUseKey));
      return stored.map(parseLastUsedAt);
    } catch {
      // One value that cannot be read must not hide the others, so read them one by one.
      const lastUses: (number | undefined)[] = [];
      for (const id of ids) lastUses.push(await readLastUsedAt(id));
      return lastUses;
    }
  }
  // When each id's failed or still pending last-use write started. Such a write stores nothing to
  // measure the window from, so without this every verify would wait on another one.
  const unwrittenSince = new Map<string, number>();
  const withinWindow = (time: number, since: number | undefined) =>
    since !== undefined && time - since < lastUseWindow;
  /**
   * Records an accepted key unless its last use, or this service's last failed or pending write, is
   * under a window old. The write is skipped when another verify wrote first, or when a revoke or
   * rotation changed the record since `recordBytes` was read. It only reads the record, so it never
   * makes revoke or rotate fail. A failure never rejects the key.
   */
  async function recordUse(id: string, recordBytes: Uint8Array) {
    try {
      const key = lastUseKey(id);
      const previous = await storage.get(key);
      const lastUsedAt = now();
      if (
        withinWindow(lastUsedAt, parseLastUsedAt(previous)) ||
        withinWindow(lastUsedAt, unwrittenSince.get(id))
      )
        return;
      unwrittenSince.set(id, lastUsedAt);
      await storageConditionalBatch(
        storage,
        [
          { key: recordKey(id), expectedValue: recordBytes },
          { key, expectedValue: previous },
        ],
        [{ type: 'put', key, value: encode({ lastUsedAt }) }],
      );
      // A lost condition is not a failure: the next verify reads again. A write that settles late
      // leaves a newer attempt's mark in place.
      if (unwrittenSince.get(id) === lastUsedAt) unwrittenSince.delete(id);
    } catch {
      // Recording last use is best effort.
    }
  }
  async function mint(target: Omit<Record, 'id' | 'verifier'>) {
    const id = random();
    const secret = `lgk_${id}_${random()}`;
    return { secret, record: { ...target, id, verifier: await digest(secret) } };
  }
  async function issue(
    actor: Actor,
    target: Omit<ApiKeyMetadata, 'id' | 'revokedAt' | 'retiresAt' | 'lastUsedAt'>,
  ) {
    const input = {
      label: target.label,
      workspaceId: target.workspaceId,
      subject: target.subject,
      scopes: [...target.scopes],
      ...(target.expiresAt === undefined ? {} : { expiresAt: target.expiresAt }),
    };
    if (
      !input.workspaceId ||
      !input.subject ||
      !input.label ||
      input.scopes.some((scope) => typeof scope !== 'string' || scope.length === 0) ||
      (input.expiresAt !== undefined &&
        (!Number.isFinite(input.expiresAt) || input.expiresAt <= now()))
    )
      throw new TypeError('Invalid credential');
    await authorize(actor, 'issue', input);
    const authority = await resolveAuthority({
      workspaceId: input.workspaceId,
      subject: input.subject,
    });
    if (
      !authority ||
      authority.workspaceId !== input.workspaceId ||
      authority.subject !== input.subject ||
      input.scopes.some((scope) => !authority.scopes.includes(scope))
    )
      throw new Error('Forbidden');
    const { secret, record } = await mint(input);
    const key = recordKey(record.id);
    if (
      !(await storageConditionalBatch(
        storage,
        [{ key, expectedValue: null }],
        [
          { type: 'put', key, value: encode(record) },
          {
            type: 'put',
            key: indexKey(record.workspaceId, record.subject, record.id),
            value: encode(record.id),
          },
        ],
      ))
    )
      throw new Error('Credential collision');
    return { ...metadata(record, undefined), secret };
  }
  /**
   * One key of this service account by its ID, as `list` shows it and under the same `list`
   * authorization, without reading the account's other keys. Another owner's key and an ID that
   * was never issued are both `null`.
   */
  async function find(
    actor: Actor,
    target: { workspaceId: string; subject: string; id: string },
  ): Promise<ApiKeyMetadata | null> {
    const { workspaceId, subject, id } = target;
    await authorize(actor, 'list', { workspaceId, subject, scopes: [] });
    const found = await readOwned({ workspaceId, subject, id });
    return found && metadata(found.record, await readLastUsedAt(found.record.id));
  }
  async function list(actor: Actor, target: { workspaceId: string; subject: string }) {
    target = { ...target };
    await authorize(actor, 'list', { ...target, scopes: [] });
    const prefix = indexKey(target.workspaceId, target.subject, '');
    const recordKeys: string[] = [];
    for await (const [key] of storage.scan(prefix))
      recordKeys.push(recordKey(key.slice(prefix.length)));
    const stored = await storageGetMany(storage, recordKeys);
    const records = stored.flatMap((raw) => (raw ? [parseRecord(raw)] : []));
    const lastUses = await readLastUses(records.map(({ id }) => id));
    return records.map((record, index) => metadata(record, lastUses[index]));
  }
  async function rotate(
    actor: Actor,
    target: { workspaceId: string; subject: string; id: string; retiresAt: number },
  ) {
    target = { ...target };
    await authorize(actor, 'rotate', { ...target, scopes: [] });
    const found = await readOwned(target);
    if (
      !found ||
      found.record.revokedAt !== undefined ||
      found.record.retiresAt !== undefined ||
      (found.record.expiresAt !== undefined && now() >= found.record.expiresAt) ||
      !Number.isFinite(target.retiresAt) ||
      target.retiresAt <= now()
    )
      throw new Error('Credential unavailable');
    await authorize(actor, 'rotate', found.record);
    const authority = await resolveAuthority({
      workspaceId: found.record.workspaceId,
      subject: found.record.subject,
    });
    if (
      !authority ||
      authority.workspaceId !== target.workspaceId ||
      authority.subject !== target.subject ||
      found.record.scopes.some((scope) => !authority.scopes.includes(scope))
    )
      throw new Error('Forbidden');
    const { id: _id, verifier: _verifier, ...details } = found.record;
    const { secret, record } = await mint(details);
    const key = recordKey(target.id);
    const replacementKey = recordKey(record.id);
    const applied = await storageConditionalBatch(
      storage,
      [
        { key, expectedValue: found.raw },
        { key: replacementKey, expectedValue: null },
      ],
      [
        { type: 'put', key, value: encode({ ...found.record, retiresAt: target.retiresAt }) },
        { type: 'put', key: replacementKey, value: encode(record) },
        {
          type: 'put',
          key: indexKey(record.workspaceId, record.subject, record.id),
          value: encode(record.id),
        },
      ],
    );
    if (!applied) throw new Error('Credential changed');
    return { ...metadata(record, undefined), secret };
  }
  async function revoke(
    actor: Actor,
    target: { workspaceId: string; subject: string; id: string },
  ) {
    target = { ...target };
    await authorize(actor, 'revoke', { ...target, scopes: [] });
    const found = await readOwned(target);
    if (!found) throw new Error('Credential unavailable');
    if (found.record.revokedAt !== undefined) return;
    if (
      !(await storageConditionalBatch(
        storage,
        [{ key: recordKey(target.id), expectedValue: found.raw }],
        [
          {
            type: 'put',
            key: recordKey(target.id),
            value: encode({ ...found.record, revokedAt: now() }),
          },
        ],
      ))
    )
      throw new Error('Credential changed');
  }
  async function verify(secret: string): Promise<(ApiKeyAuthority & { id: string }) | null> {
    const match = /^lgk_([0-9a-f]{64})_[0-9a-f]{64}$/.exec(secret);
    if (!match) return null;
    const found = await read(match[1]!);
    if (
      !found ||
      found.record.revokedAt !== undefined ||
      (found.record.expiresAt !== undefined && now() >= found.record.expiresAt) ||
      (found.record.retiresAt !== undefined && now() >= found.record.retiresAt)
    )
      return null;
    const verifier = Uint8Array.from(found.record.verifier.match(/.{2}/g) ?? [], (byte) =>
      Number.parseInt(byte, 16),
    );
    if (
      !findConstantTimeDigestMatch(await digestApiKey(secret), [{ digest: verifier, value: true }])
    )
      return null;
    const authority = await resolveAuthority({
      workspaceId: found.record.workspaceId,
      subject: found.record.subject,
    });
    if (
      !authority ||
      authority.workspaceId !== found.record.workspaceId ||
      authority.subject !== found.record.subject
    )
      return null;
    const verified = {
      id: found.record.id,
      workspaceId: authority.workspaceId,
      subject: authority.subject,
      scopes: found.record.scopes.filter((scope) => authority.scopes.includes(scope)),
    };
    await recordUse(verified.id, found.raw);
    return verified;
  }
  function withSession<Session>(
    authenticateSession: (request: Request) => Promise<Session | Response>,
  ) {
    return async (
      request: Request,
    ): Promise<Session | (ApiKeyAuthority & { id: string }) | Response> => {
      if (request.headers.has('x-api-key')) {
        if (request.headers.has('authorization'))
          return new Response('Unauthorized', { status: 401 });
        return (
          (await verify(request.headers.get('x-api-key') ?? '')) ??
          new Response('Unauthorized', { status: 401 })
        );
      }
      if (request.headers.has('authorization'))
        return new Response('Unauthorized', { status: 401 });
      return authenticateSession(request);
    };
  }
  return { issue, find, list, rotate, revoke, verify, withSession };
}
