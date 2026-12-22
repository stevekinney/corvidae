/**
 * The registry of stable, opaque connection identifiers (COR-3248). A host that already holds a
 * ChatGPT account pointer and provider keys names each one a connection; this registry gives it an
 * identifier that survives restarts, interrupted upgrades and retries.
 *
 * The identifier is derived, never minted: `connection-` and the first 32 hex characters of the
 * sha256 of the JSON array `["model-connections.connection-id.v1", workspaceId, ownerId, provider,
 * kind, reference]`. The array form separates the fields, so none can slide into another, and the
 * leading label separates this derivation from every other digest in a home. The same home facts
 * always give the same identifier, so a write that was interrupted, lost or repeated can never
 * produce a second one.
 *
 * The registry record is the persisted confirmation of those derivations and the descriptor each
 * names. It is a one-way door, so it is versioned and strict:
 *
 * ```json
 * { "version": 1, "entries": [ { "id": "connection-…", "provider": "…", "kind": "plan", "reference": "…" } ] }
 * ```
 *
 * It is stored as a sealed record under `outbound-credentials:<owner>:<workspace>:connection-registry:registry`.
 * Every entry has exactly those four own properties, `entries` is sorted by `id` and holds each
 * identifier once, and an `id` that is not the derivation of its own fields is contradictory, so a
 * record that names an identifier its source does not produce is unreadable. An unreadable record
 * holds nothing the sources cannot give again, so it is replaced by the next write; a record of a
 * newer version is never replaced.
 *
 * One conditional write adds an entry, and one removes the entry of a source the home no longer
 * holds. A home that cannot write (remote, shared, read-only) still
 * has every identifier, unpersisted.
 *
 * @module connection-registry
 */

import { sha256HexSync } from '@lostgradient/cryptography';

import { credentialKeyOf } from './credential-store-format.ts';
import type { SealedCredentialStore } from './credential-store.ts';
import { CredentialStoreError } from './credential-store.ts';
import { parseModelConnection, type ModelConnection } from './descriptor.ts';

/** The provider the registry record is bound under. */
export const CONNECTION_REGISTRY_PROVIDER = 'connection-registry';

/** The connection of the registry record. */
const REGISTRY_CONNECTION = 'registry';

/** The current registry version. */
export const CONNECTION_REGISTRY_VERSION = 1;

/** The most entries a registry holds, so a hostile record cannot exhaust memory. */
const MAXIMUM_ENTRIES = 256;

const ID_LABEL = 'model-connections.connection-id.v1';
const ID_PREFIX = 'connection-';
const ID_DIGEST_CHARACTERS = 32;
const WRITE_ATTEMPTS = 5;

/** What a connection is made from: the facts of the home that name it. */
export type ConnectionSource = {
  /** The provider's name, as a saved model choice prefixes it (`chatgpt`, `openai`). */
  readonly provider: string;
  /** `plan` is a signed-in account that bills its plan; `api-key` is a key that bills itself. */
  readonly kind: 'plan' | 'api-key';
  /**
   * What the host's credential reader understands: the account pointer's store key for a plan, the
   * secret name for a key. Never a credential.
   */
  readonly reference: string;
};

/** One registered connection. */
export type RegisteredConnection = ConnectionSource & { readonly id: string };

/** The stable identifier of a source in one home. */
export function connectionIdOf(
  workspaceId: string,
  ownerId: string,
  source: ConnectionSource,
): string {
  const digest = sha256HexSync(
    JSON.stringify([
      ID_LABEL,
      workspaceId,
      ownerId,
      source.provider,
      source.kind,
      source.reference,
    ]),
  );
  return `${ID_PREFIX}${digest.slice(0, ID_DIGEST_CHARACTERS)}`;
}

/**
 * The connection a saved model choice (`provider/model`) names among `connections`, or `undefined`
 * when the provider has none or more than one. A saved choice is never rewritten: it names a
 * provider, and the provider's connection is the same on every start.
 */
export function connectionForChoice(
  connections: readonly RegisteredConnection[],
  choice: string,
): RegisteredConnection | undefined {
  const slash = choice.indexOf('/');
  if (slash <= 0) return undefined;
  const provider = choice.slice(0, slash);
  const matches = connections.filter((entry) => entry.provider === provider);
  return matches.length === 1 ? matches[0] : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactlyOwn(value: Record<string, unknown>, names: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === names.length && names.every((name) => Object.hasOwn(value, name));
}

/** Why a stored registry could not be read. */
export type RegistryRejection = 'malformed' | 'unsupported-version';

/** The result of reading a registry value. */
export type ParsedRegistry =
  | { readonly ok: true; readonly entries: readonly RegisteredConnection[] }
  | { readonly ok: false; readonly reason: RegistryRejection };

/**
 * Reads a stored registry value, own properties only. Anything it cannot place is refused: a
 * non-object, extra or missing properties, another version, an empty or non-text field, a kind it
 * does not know, entries out of order or repeated, and an identifier that is not the derivation of
 * its entry.
 */
export function parseConnectionRegistry(
  value: unknown,
  workspaceId: string,
  ownerId: string,
): ParsedRegistry {
  if (!isPlainObject(value) || !Object.hasOwn(value, 'version'))
    return { ok: false, reason: 'malformed' };
  const version: unknown = value['version'];
  if (typeof version === 'number' && version !== CONNECTION_REGISTRY_VERSION)
    return { ok: false, reason: 'unsupported-version' };
  if (version !== CONNECTION_REGISTRY_VERSION || !hasExactlyOwn(value, ['version', 'entries']))
    return { ok: false, reason: 'malformed' };
  const entries: unknown = value['entries'];
  if (!Array.isArray(entries) || entries.length > MAXIMUM_ENTRIES)
    return { ok: false, reason: 'malformed' };
  const parsed: RegisteredConnection[] = [];
  for (const entry of entries as unknown[]) {
    if (!isPlainObject(entry) || !hasExactlyOwn(entry, ['id', 'provider', 'kind', 'reference']))
      return { ok: false, reason: 'malformed' };
    const { id, provider, kind, reference } = entry;
    if (
      typeof id !== 'string' ||
      typeof provider !== 'string' ||
      provider === '' ||
      (kind !== 'plan' && kind !== 'api-key') ||
      typeof reference !== 'string' ||
      reference === ''
    )
      return { ok: false, reason: 'malformed' };
    if (id !== connectionIdOf(workspaceId, ownerId, { provider, kind, reference }))
      return { ok: false, reason: 'malformed' };
    const previous = parsed.at(-1);
    if (previous !== undefined && previous.id >= id) return { ok: false, reason: 'malformed' };
    parsed.push({ id, provider, kind, reference });
  }
  return { ok: true, entries: parsed };
}

/** What {@link createConnectionRegistry} reads. */
export type ConnectionRegistryOptions = {
  /** A sealed store over the home's records, with no legacy source: the registry has no older form. */
  readonly store: SealedCredentialStore;
  readonly workspaceId: string;
  /** The one owner of the home. */
  readonly ownerId: string;
  /** The deployment every descriptor names as its audience. */
  readonly audience: string;
};

/** The result of {@link ConnectionRegistry.ensure}. */
export type EnsuredConnection = {
  readonly connection: RegisteredConnection;
  /** Whether the registry record names it now. False on a home that cannot write. */
  readonly persisted: boolean;
};

/** The registry of one home. */
export type ConnectionRegistry = {
  /** The identifier of a source, derived and not stored. */
  idOf(source: ConnectionSource): string;
  /** The registered connections, or none when the record is missing or unreadable. */
  list(): Promise<readonly RegisteredConnection[]>;
  /**
   * The connection of a source, adding it with one conditional write when the record lacks it. It
   * retries a lost race. A write that throws (an interruption) leaves the record as it was, and
   * calling again adds the entry once.
   */
  ensure(source: ConnectionSource): Promise<EnsuredConnection>;
  /**
   * Removes the entry of a source the home no longer holds, with one conditional write. It does
   * nothing when the record lacks it, and leaves a record of a newer version and a home that cannot
   * write as they are. Registering the source again gives the same identifier.
   */
  remove(source: ConnectionSource): Promise<void>;
  /** The descriptor of a connection at the revision the host holds now. */
  describe(connection: RegisteredConnection, revision: number): ModelConnection;
};

/** Creates the registry of a home. See the module comment. */
export function createConnectionRegistry(options: ConnectionRegistryOptions): ConnectionRegistry {
  const { store, workspaceId, ownerId, audience } = options;
  const key = credentialKeyOf({
    ownerId,
    workspaceId,
    provider: CONNECTION_REGISTRY_PROVIDER,
    connectionId: REGISTRY_CONNECTION,
  });

  async function load() {
    const stored = await store.read(key);
    if (stored === undefined)
      return { entries: [] as readonly RegisteredConnection[], revision: undefined, newer: false };
    const parsed = parseConnectionRegistry(stored.value, workspaceId, ownerId);
    return parsed.ok
      ? { entries: parsed.entries, revision: stored.revision, newer: false }
      : { entries: [], revision: stored.revision, newer: parsed.reason === 'unsupported-version' };
  }

  const idOf = (source: ConnectionSource) => connectionIdOf(workspaceId, ownerId, source);

  /** Writes `entries` over `revision`: `false` for a lost race, `undefined` when it cannot write. */
  async function replace(
    entries: readonly RegisteredConnection[],
    revision: string | undefined,
  ): Promise<boolean | undefined> {
    try {
      const written = await store.write(
        key,
        { version: CONNECTION_REGISTRY_VERSION, entries },
        revision,
      );
      return written.ok;
    } catch (error) {
      if (
        error instanceof CredentialStoreError &&
        (error.code === 'read-only' || error.code === 'unversioned')
      )
        return undefined;
      throw error;
    }
  }

  return {
    idOf,
    async list() {
      const loaded = await load();
      return loaded.entries;
    },
    async ensure(source) {
      // The caller may change `source` once this awaits.
      const wanted: RegisteredConnection = {
        id: idOf(source),
        provider: source.provider,
        kind: source.kind,
        reference: source.reference,
      };
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
        const current = await load();
        const present = current.entries.find((entry) => entry.id === wanted.id);
        if (present !== undefined) return { connection: present, persisted: true };
        // A record of a newer version is never replaced; its identifiers are the same derivation.
        if (current.newer) return { connection: wanted, persisted: false };
        const entries = [...current.entries, wanted].toSorted((left, right) =>
          left.id < right.id ? -1 : 1,
        );
        const written = await replace(entries, current.revision);
        if (written !== false) return { connection: wanted, persisted: written === true };
      }
      throw new CredentialStoreError('unversioned');
    },
    async remove(source) {
      const id = idOf(source);
      for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
        const current = await load();
        const entries = current.entries.filter((entry) => entry.id !== id);
        if (entries.length === current.entries.length) return;
        if ((await replace(entries, current.revision)) !== false) return;
      }
      throw new CredentialStoreError('unversioned');
    },
    describe(connection, revision) {
      const parsed = parseModelConnection({
        version: 1,
        id: connection.id,
        workspace: workspaceId,
        owner: 'user',
        ownerId,
        audience,
        runtime: 'local',
        auth: connection.kind,
        billing: connection.kind,
        purpose: 'model-inference',
        reference: connection.reference,
        revision,
      });
      if (!parsed.ok) throw new CredentialStoreError('invalid-value');
      return parsed.value;
    },
  };
}
