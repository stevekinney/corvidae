/**
 * Who may do what with a connection (COR-3235): the stored record of ownership and grants, and the
 * one judgement over it. Pure and dependency-free. A host binds the record to its storage, derives
 * the actor from its own authenticated membership and supplies the clock.
 *
 * A connection is **personal** (one member's subscription, such as a signed-in plan) or **shared**
 * (managed by the workspace's administrators, such as a provider key every member's work already
 * uses). Only a personal connection takes grants, and only its owner creates, lists or revokes them.
 *
 * The record is a one-way door, so it is versioned and strict:
 *
 * ```json
 * {
 *   "version": 1,
 *   "sequence": 1,
 *   "owners": [{ "connectionId": "connection-…", "owner": "…", "ended": false }],
 *   "grants": [
 *     {
 *       "connectionId": "connection-…",
 *       "workspace": "…",
 *       "owner": "…",
 *       "grantee": "…",
 *       "permissions": ["use", "view"],
 *       "expiresAt": null,
 *       "revision": 1
 *     }
 *   ]
 * }
 * ```
 *
 * Every object has exactly those own properties. `owners` is sorted by `connectionId` and `grants`
 * by `connectionId` then `grantee`, each key once. `permissions` is sorted, non-empty and holds only
 * `use` and `view`. `expiresAt` is milliseconds since the epoch or `null`, and a grant no longer
 * applies from that millisecond on. `revision` is drawn from `sequence`, so a grant made after a
 * revocation never repeats a revision. `ended` marks a disconnected connection: it takes no grant
 * until a new sign-in claims it. No field holds a secret, an account email or a provider identity.
 * A newer version is refused and never replaced, and so is anything malformed.
 *
 * @module sharing
 */

/** The current version of the stored record. */
export const CONNECTION_SHARING_VERSION = 1;

/** The most grants, and the most owner entries, a record holds. */
const MAXIMUM_ENTRIES = 256;

/** What a grant lets its grantee do. `use` includes seeing the connection. */
export type ConnectionPermission = 'use' | 'view';

/** Who owns one connection, and whether it was disconnected. */
export type ConnectionOwnership = {
  readonly connectionId: string;
  readonly owner: string;
  readonly ended: boolean;
};

/** One grant of a personal connection to one other member. */
export type ConnectionGrant = {
  readonly connectionId: string;
  readonly workspace: string;
  readonly owner: string;
  readonly grantee: string;
  readonly permissions: readonly ConnectionPermission[];
  readonly expiresAt: number | null;
  readonly revision: number;
};

/** The stored record. */
export type ConnectionSharing = {
  readonly version: typeof CONNECTION_SHARING_VERSION;
  readonly sequence: number;
  readonly owners: readonly ConnectionOwnership[];
  readonly grants: readonly ConnectionGrant[];
};

/** The record of a home that has stored none. */
export const EMPTY_CONNECTION_SHARING: ConnectionSharing = Object.freeze({
  version: CONNECTION_SHARING_VERSION,
  sequence: 0,
  owners: Object.freeze([]),
  grants: Object.freeze([]),
});

/** The result of reading a stored record. */
export type ParsedConnectionSharing =
  | { readonly ok: true; readonly sharing: ConnectionSharing }
  | { readonly ok: false; readonly reason: 'malformed' | 'unsupported-version' };

/** Whether `value` is a plain object whose own properties are exactly `names`. */
function shaped(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** Whether two adjacent keys are in strict order, so a list holds each once. */
function ascending(previous: readonly string[], next: readonly string[]): boolean {
  for (const [index, value] of previous.entries()) {
    const other = next[index] ?? '';
    if (value !== other) return value < other;
  }
  return false;
}

function parseOwnership(value: unknown): ConnectionOwnership | undefined {
  if (!shaped(value, ['connectionId', 'owner', 'ended'])) return undefined;
  const { connectionId, owner, ended } = value;
  if (!text(connectionId) || !text(owner) || typeof ended !== 'boolean') return undefined;
  return { connectionId, owner, ended };
}

function parsePermissions(value: unknown): ConnectionPermission[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2) return undefined;
  const permissions: ConnectionPermission[] = [];
  for (const permission of value as unknown[]) {
    if (permission !== 'use' && permission !== 'view') return undefined;
    const previous = permissions.at(-1);
    if (previous !== undefined && previous >= permission) return undefined;
    permissions.push(permission);
  }
  return permissions;
}

function parseGrant(value: unknown, workspaceId: string, sequence: number) {
  const names = [
    'connectionId',
    'workspace',
    'owner',
    'grantee',
    'permissions',
    'expiresAt',
    'revision',
  ];
  if (!shaped(value, names)) return undefined;
  const { connectionId, workspace, owner, grantee, expiresAt, revision } = value;
  const permissions = parsePermissions(value['permissions']);
  if (
    !text(connectionId) ||
    workspace !== workspaceId ||
    !text(owner) ||
    !text(grantee) ||
    grantee === owner ||
    permissions === undefined ||
    (expiresAt !== null && !count(expiresAt)) ||
    !count(revision) ||
    revision === 0 ||
    revision > sequence
  )
    return undefined;
  const grant: ConnectionGrant = {
    connectionId,
    workspace,
    owner,
    grantee,
    permissions,
    expiresAt,
    revision,
  };
  return grant;
}

/** Reads each entry of a stored list, or `undefined` when any is unreadable or out of order. */
function parseList<Entry>(
  value: unknown,
  parse: (entry: unknown) => Entry | undefined,
  keyOf: (entry: Entry) => readonly string[],
): Entry[] | undefined {
  if (!Array.isArray(value) || value.length > MAXIMUM_ENTRIES) return undefined;
  const entries: Entry[] = [];
  for (const raw of value as unknown[]) {
    const entry = parse(raw);
    if (entry === undefined) return undefined;
    const previous = entries.at(-1);
    if (previous !== undefined && !ascending(keyOf(previous), keyOf(entry))) return undefined;
    entries.push(entry);
  }
  return entries;
}

/** Reads a stored record of the workspace `workspaceId`, own properties only. */
export function parseConnectionSharing(
  value: unknown,
  workspaceId: string,
): ParsedConnectionSharing {
  const malformed = { ok: false, reason: 'malformed' } as const;
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'version'))
    return malformed;
  const version: unknown = Reflect.get(value, 'version');
  if (typeof version === 'number' && version > CONNECTION_SHARING_VERSION)
    return { ok: false, reason: 'unsupported-version' };
  if (!shaped(value, ['version', 'sequence', 'owners', 'grants'])) return malformed;
  const sequence = value['sequence'];
  if (version !== CONNECTION_SHARING_VERSION || !count(sequence)) return malformed;
  const owners = parseList(value['owners'], parseOwnership, (entry) => [entry.connectionId]);
  const grants = parseList(
    value['grants'],
    (entry) => parseGrant(entry, workspaceId, sequence),
    (entry) => [entry.connectionId, entry.grantee],
  );
  if (owners === undefined || grants === undefined) return malformed;
  return { ok: true, sharing: { version, sequence, owners, grants } };
}

/** The ownership entry of a connection, or `undefined` when none was recorded. */
export function ownershipOf(
  sharing: ConnectionSharing,
  connectionId: string,
): ConnectionOwnership | undefined {
  return sharing.owners.find((entry) => entry.connectionId === connectionId);
}

function withOwnership(
  sharing: ConnectionSharing,
  ownership: ConnectionOwnership,
): readonly ConnectionOwnership[] {
  return [
    ...sharing.owners.filter((entry) => entry.connectionId !== ownership.connectionId),
    ownership,
  ].toSorted((left, right) => (left.connectionId < right.connectionId ? -1 : 1));
}

/**
 * The record's grants cut to `grants`. Taking any away moves the sequence on, so nothing read
 * before the removal can name the record it left.
 */
const keeping = (sharing: ConnectionSharing, grants: ConnectionSharing['grants']) => ({
  grants,
  sequence: grants.length === sharing.grants.length ? sharing.sequence : sharing.sequence + 1,
});

const withoutGrantsOf = (sharing: ConnectionSharing, connectionId: string) =>
  keeping(
    sharing,
    sharing.grants.filter((grant) => grant.connectionId !== connectionId),
  );

/**
 * The record after `owner` signed the connection in. The same owner signing in again to a
 * connection that was not disconnected keeps its grants. Any other sign-in starts with none, so a
 * grant of a disconnected or replaced account is never revived.
 */
export function claimConnection(
  sharing: ConnectionSharing,
  connectionId: string,
  owner: string,
): ConnectionSharing {
  const held = ownershipOf(sharing, connectionId);
  const kept = held !== undefined && !held.ended && held.owner === owner;
  return {
    ...sharing,
    owners: withOwnership(sharing, { connectionId, owner, ended: false }),
    ...(kept ? {} : withoutGrantsOf(sharing, connectionId)),
  };
}

/** The record after the connection was disconnected: no grants, and none until a new claim. */
export function endConnection(
  sharing: ConnectionSharing,
  connectionId: string,
  owner: string,
): ConnectionSharing {
  return {
    ...sharing,
    owners: withOwnership(sharing, {
      connectionId,
      owner: ownershipOf(sharing, connectionId)?.owner ?? owner,
      ended: true,
    }),
    ...withoutGrantsOf(sharing, connectionId),
  };
}

/** What an owner asks a grant to say. */
export type GrantRequest = {
  readonly connectionId: string;
  readonly workspace: string;
  readonly owner: string;
  readonly grantee: string;
  readonly permissions: readonly ConnectionPermission[];
  readonly expiresAt: number | null;
  /**
   * What the owner last read: the revision the grant has now, or, to create one, the record's
   * `sequence`. `null` reads as `0`, a record that has never held a grant.
   */
  readonly expectedRevision: number | null;
};

/** The result of {@link putGrant}. `changed` is false when the record already says this. */
export type PutGrantResult =
  | {
      readonly ok: true;
      readonly sharing: ConnectionSharing;
      readonly grant: ConnectionGrant;
      readonly changed: boolean;
    }
  | { readonly ok: false; readonly reason: 'conflict' | 'ended' | 'limit' };

/**
 * Creates or replaces the grantee's grant. Asking again for what the record already says succeeds
 * without a change, so a write whose answer was lost is safe to repeat. Otherwise
 * `expectedRevision` must name the grant held now, so a stale replacement cannot undo a revocation,
 * and a creation must name the record's `sequence`, which the grant it once made has moved past, so
 * a creation repeated after a revocation gives nothing back.
 */
export function putGrant(sharing: ConnectionSharing, request: GrantRequest): PutGrantResult {
  const { connectionId, workspace, owner, grantee, expiresAt, expectedRevision } = request;
  const permissions = [...new Set(request.permissions)].toSorted();
  const ownership = ownershipOf(sharing, connectionId);
  if (ownership !== undefined && (ownership.ended || ownership.owner !== owner))
    return { ok: false, reason: 'ended' };
  const held = sharing.grants.find(
    (grant) => grant.connectionId === connectionId && grant.grantee === grantee,
  );
  if (
    held !== undefined &&
    held.owner === owner &&
    held.expiresAt === expiresAt &&
    held.permissions.join() === permissions.join()
  )
    return { ok: true, sharing, grant: held, changed: false };
  const read = held === undefined ? (expectedRevision ?? 0) : expectedRevision;
  if (read !== (held?.revision ?? sharing.sequence)) return { ok: false, reason: 'conflict' };
  if (held === undefined && sharing.grants.length >= MAXIMUM_ENTRIES)
    return { ok: false, reason: 'limit' };
  const sequence = sharing.sequence + 1;
  const grant: ConnectionGrant = {
    connectionId,
    workspace,
    owner,
    grantee,
    permissions,
    expiresAt,
    revision: sequence,
  };
  return {
    ok: true,
    changed: true,
    grant,
    sharing: {
      ...sharing,
      sequence,
      owners: withOwnership(sharing, { connectionId, owner, ended: false }),
      grants: [...sharing.grants.filter((entry) => entry !== held), grant].toSorted(
        (left, right) =>
          ascending([left.connectionId, left.grantee], [right.connectionId, right.grantee])
            ? -1
            : 1,
      ),
    },
  };
}

/** The record without the grantee's grant; the same record when there is none. */
export function removeGrant(
  sharing: ConnectionSharing,
  connectionId: string,
  grantee: string,
): ConnectionSharing {
  const grants = sharing.grants.filter(
    (grant) => grant.connectionId !== connectionId || grant.grantee !== grantee,
  );
  return grants.length === sharing.grants.length
    ? sharing
    : { ...sharing, ...keeping(sharing, grants) };
}

/** The grant that applies to `grantee` at `now`: same connection, workspace and current owner. */
export function activeGrant(
  sharing: ConnectionSharing,
  facts: {
    readonly connectionId: string;
    readonly workspace: string;
    readonly owner: string;
    readonly grantee: string;
    readonly now: number;
  },
): ConnectionGrant | undefined {
  return sharing.grants.find(
    (grant) =>
      grant.connectionId === facts.connectionId &&
      grant.grantee === facts.grantee &&
      grant.workspace === facts.workspace &&
      grant.owner === facts.owner &&
      (grant.expiresAt === null || facts.now < grant.expiresAt),
  );
}

/** What can be asked of a connection. */
export type ConnectionOperation =
  | 'list'
  | 'detail'
  | 'authorize'
  | 'disconnect'
  | 'use'
  | 'grant.create'
  | 'grant.list'
  | 'grant.revoke';

/** A person the host authenticated as a current member of the workspace. */
export type ConnectionActor = {
  readonly owner: string;
  readonly administrator: boolean;
};

/**
 * A connection's ownership as the host holds it. A personal connection with no `owner` belongs to
 * nobody the host can name: an administrator may manage it and nobody may use it.
 */
export type ConnectionStanding =
  | { readonly ownership: 'shared' }
  | { readonly ownership: 'personal'; readonly owner: string | undefined };

/**
 * `unknown` means the actor may not learn the connection exists, and a host answers it as it answers
 * an identifier that names nothing. `not-shareable` is a grant operation on a shared connection,
 * which every member already uses.
 */
export type ConnectionDecision = 'allowed' | 'forbidden' | 'unknown' | 'not-shareable';

/** The one judgement: whether `actor` may do `operation`, given the grant that applies to them. */
export function decideConnection(
  operation: ConnectionOperation,
  actor: ConnectionActor,
  connection: ConnectionStanding,
  grant: Pick<ConnectionGrant, 'permissions'> | undefined,
): ConnectionDecision {
  const manages = operation === 'authorize' || operation === 'disconnect';
  const grants = operation.startsWith('grant.');
  const allow = (allowed: boolean): ConnectionDecision => (allowed ? 'allowed' : 'forbidden');
  if (connection.ownership === 'shared') {
    if (grants) return actor.administrator ? 'not-shareable' : 'forbidden';
    return allow(!manages || actor.administrator);
  }
  const owns = connection.owner === actor.owner;
  const unowned = connection.owner === undefined && actor.administrator;
  if (!owns && !unowned && grant === undefined) return 'unknown';
  if (grants) return allow(owns);
  if (manages) return allow(owns || unowned);
  if (operation === 'use') return allow(owns || grant?.permissions.includes('use') === true);
  return 'allowed';
}
