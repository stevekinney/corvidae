/**
 * Who in this home's workspace may list, manage and use its model connections (COR-3235). The
 * record and the judgement are `@lostgradient/model-connections/sharing`; this module binds them to
 * the home's sealed store and the host's member directory. Every route and every dispatch asks
 * here, so there is one gate.
 *
 * - The signed-in plan is **personal**. In a workspace with members it belongs to the member whose
 *   sign-in completed, and to nobody when none was recorded, when it was disconnected, or when that
 *   member has left: an administrator may then manage it and no member may use it. On a one-person
 *   host it belongs to that person.
 * - A provider key is **shared**: every member's work already uses it, and administrators manage it.
 *
 * The record is stored sealed beside the connection registry, under
 * `outbound-credentials:<home owner>:<workspace>:connection-sharing:sharing`, and is changed only by
 * conditional writes. A record that cannot be read (damaged, or written by a newer version) grants
 * nothing and is never replaced.
 *
 * @module connection-access
 */

import type { WorkspaceMembership } from '@lostgradient/bureau';
import {
  credentialKeyOf,
  type SealedCredentialStore,
} from '@lostgradient/model-connections/credential-store';
import {
  activeGrant,
  claimConnection,
  decideConnection,
  EMPTY_CONNECTION_SHARING,
  endConnection,
  ownershipOf,
  parseConnectionSharing,
  putGrant,
  removeGrant,
  type ConnectionDecision,
  type ConnectionGrant,
  type ConnectionOperation,
  type ConnectionPermission,
  type ConnectionSharing,
  type ConnectionStanding,
} from '@lostgradient/model-connections/sharing';
import type { RegisteredConnection } from '@lostgradient/model-connections/sign-in-store';

const WRITE_ATTEMPTS = 5;

/** Why a connection operation was refused. */
export type ConnectionRefusal =
  | Exclude<ConnectionDecision, 'allowed'>
  | 'conflict'
  | 'ended'
  | 'limit'
  | 'unknown-member'
  | 'identity-changed'
  | 'unreadable';

/** A refused operation. It carries only its code, never an identity, a key or a cause's text. */
export class ConnectionRefusedError extends Error {
  /** Why the operation was refused. */
  readonly code: ConnectionRefusal;

  constructor(code: ConnectionRefusal) {
    super(code);
    this.name = 'ConnectionRefusedError';
    this.code = code;
  }
}

/** What a caller may be told about a connection. No reference, account or person. */
export type ConnectionSummary = {
  /** The connection's identifier in the home's registry. */
  readonly id: string;
  /** The model provider it signs in to. */
  readonly provider: string;
  /** How it signs in, such as an API key or a plan. */
  readonly kind: RegisteredConnection['kind'];
  /** Whether one member owns it or the workspace shares it. */
  readonly ownership: ConnectionStanding['ownership'];
  /** Why the caller sees it. */
  readonly access: 'owner' | 'administrator' | 'grantee' | 'member';
  /** Whether the caller may run work with it. */
  readonly canUse: boolean;
  /** Whether the caller may disconnect it. */
  readonly canManage: boolean;
};

/** One grant as its connection's owner sees it. */
export type GrantSummary = Pick<
  ConnectionGrant,
  'grantee' | 'permissions' | 'expiresAt' | 'revision'
>;

/** What an owner asks a grant to say. */
export type GrantInput = {
  /** The owner identity of the member who receives the grant. */
  readonly grantee: string;
  /** What the grantee may do with the connection. */
  readonly permissions: readonly ConnectionPermission[];
  /** When the grant ends, in milliseconds since the epoch, or `null` for no end. */
  readonly expiresAt: number | null;
  /** What the owner last read: the grant's revision, or the record's `sequence` to create one. */
  readonly expectedRevision: number | null;
};

/** What {@link createConnectionAccess} reads. */
export type ConnectionAccessOptions = {
  /** Where the sealed record of owners and grants is kept. */
  readonly store: Pick<SealedCredentialStore, 'read' | 'write'>;
  /** The workspace the record belongs to. */
  readonly workspaceId: string;
  /** The home's own owner, which the record is stored under. */
  readonly homeOwner: string;
  /** Whether the host has a member directory: more than the home's one person. */
  readonly shared: boolean;
  /** The connections the home holds. It must read no credential. */
  readonly connections: () => Promise<readonly RegisteredConnection[]>;
  /** The member an owner identity names now, `null` when none; it throws when it cannot say. */
  readonly member: (owner: string) => Promise<WorkspaceMembership | null>;
  /** Milliseconds since the epoch. Defaults to `Date.now`. */
  readonly now?: () => number;
};

/** The gate. */
export type ConnectionAccess = ReturnType<typeof createConnectionAccess>;

/** A connection's owner record as one moment had it; both absent when it never had one. */
export type PlanHolder = {
  /** The owner identity recorded for the connection. */
  readonly owner: string | undefined;
  /** Whether a disconnect ended that ownership. */
  readonly ended: boolean | undefined;
};

/** Whether `actor` administers the workspace. */
export const administers = (actor: WorkspaceMembership) =>
  actor.capabilities.includes('workspace:manage');

/** The signed-in plan's connection, judged whether or not the registry names it yet. */
const planConnection = (id: string): RegisteredConnection => ({
  id,
  provider: 'chatgpt',
  kind: 'plan',
  reference: '',
});

/** Creates the gate of one home. */
export function createConnectionAccess(options: ConnectionAccessOptions) {
  const { store, workspaceId, homeOwner, shared, connections } = options;
  const now = options.now ?? (() => Date.now());
  const key = credentialKeyOf({
    ownerId: homeOwner,
    workspaceId,
    provider: 'connection-sharing',
    connectionId: 'sharing',
  });

  /** The member an owner names now, or `undefined`. */
  async function member(owner: string): Promise<WorkspaceMembership | undefined> {
    const found = await options.member(owner);
    return found !== null &&
      found.owner === owner &&
      found.workspaceId === workspaceId &&
      found.capabilities.includes('workspace:use')
      ? found
      : undefined;
  }

  async function load() {
    let stored: Awaited<ReturnType<typeof store.read>>;
    try {
      stored = await store.read(key);
    } catch {
      throw new ConnectionRefusedError('unreadable');
    }
    if (stored === undefined) return { sharing: EMPTY_CONNECTION_SHARING, revision: undefined };
    const parsed = parseConnectionSharing(stored.value, workspaceId);
    if (!parsed.ok) throw new ConnectionRefusedError('unreadable');
    return { sharing: parsed.sharing, revision: stored.revision };
  }

  /**
   * One conditional write of what `change` makes of the record it reads, judged again after every
   * lost race. A record left as it was is not written. A write that throws leaves the caller to
   * repeat the request, which reads what happened.
   */
  async function update<Value>(
    change: (
      sharing: ConnectionSharing,
      recorded: boolean,
    ) => Promise<{ next: ConnectionSharing; value: Value }>,
  ): Promise<Value> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      const { sharing, revision } = await load();
      const { next, value } = await change(sharing, revision !== undefined);
      if (next === sharing) return value;
      const written = await store.write(key, next, revision);
      if (written.ok) return value;
    }
    throw new ConnectionRefusedError('conflict');
  }

  /**
   * Refuses a sign-in that no longer belongs to the plan as it stood when it started. In a
   * workspace with members, one that someone else signed in, or signed out, since is refused.
   */
  function refuseOvertaken(
    sharing: ConnectionSharing,
    connectionId: string,
    owner: string,
    atStart: PlanHolder | undefined,
  ): void {
    const held = ownershipOf(sharing, connectionId);
    if (!shared || atStart === undefined || held === undefined || held.owner === owner) return;
    if (held.owner !== atStart.owner || held.ended !== atStart.ended)
      throw new ConnectionRefusedError('conflict');
  }

  /** Who holds `connection` now. */
  async function standingOf(
    sharing: ConnectionSharing,
    connection: RegisteredConnection,
  ): Promise<ConnectionStanding> {
    if (connection.kind === 'api-key') return { ownership: 'shared' };
    const entry = ownershipOf(sharing, connection.id);
    const recorded = entry === undefined || entry.ended ? undefined : entry.owner;
    if (!shared) return { ownership: 'personal', owner: recorded ?? homeOwner };
    // A lookup that fails leaves the plan its holder's: nobody takes it over on an outage, and
    // everyone else is answered as while the holder is found, which is as though there were none.
    const departed =
      recorded !== undefined &&
      (await member(recorded).then(
        (found) => found === undefined,
        () => false,
      ));
    return { ownership: 'personal', owner: departed ? undefined : recorded };
  }

  function grantOf(
    sharing: ConnectionSharing,
    standing: ConnectionStanding,
    connectionId: string,
    grantee: string,
  ) {
    if (standing.ownership !== 'personal' || standing.owner === undefined) return undefined;
    return activeGrant(sharing, {
      connectionId,
      workspace: workspaceId,
      owner: standing.owner,
      grantee,
      now: now(),
    });
  }

  /**
   * Whether each of `owners` names a member who is a person, not a service, and may use the
   * connection now: its holder, or one holding a live grant. The record is read again after the
   * memberships, and the holder whose membership was read must still hold it.
   */
  async function everyMayUse(connectionId: string, owners: readonly string[]): Promise<boolean> {
    const before = await load();
    const holder = ownershipOf(before.sharing, connectionId)?.owner;
    if (holder === undefined) return false;
    const [owner, ...actors] = await Promise.all([holder, ...owners].map(member));
    if (owner === undefined) return false;
    const { sharing } = await load();
    const held = ownershipOf(sharing, connectionId);
    if (held === undefined || held.ended || held.owner !== holder) return false;
    const standing = { ownership: 'personal', owner: held.owner } as const;
    return actors.every(
      (actor) =>
        actor !== undefined &&
        actor.actorKind !== 'service' &&
        decideConnection(
          'use',
          { owner: actor.owner, administrator: false },
          standing,
          grantOf(sharing, standing, connectionId, actor.owner),
        ) === 'allowed',
    );
  }

  /**
   * Whether the plan was disconnected and `actor` is not who disconnected it: there is nothing of
   * it to tell them, as before anyone signed in.
   */
  function disconnected(
    sharing: ConnectionSharing,
    actor: WorkspaceMembership,
    connection: RegisteredConnection,
  ): boolean {
    if (!shared || connection.kind !== 'plan') return false;
    const entry = ownershipOf(sharing, connection.id);
    return entry?.ended === true && entry.owner !== actor.owner;
  }

  /**
   * Whether `actor`'s own disconnect already ended the plan's grants. They may repeat it: the
   * sign-out that follows may not have happened.
   */
  function repeats(sharing: ConnectionSharing, actor: WorkspaceMembership, connectionId: string) {
    const held = ownershipOf(sharing, connectionId);
    return held?.ended === true && held.owner === actor.owner;
  }

  /** The judgement of one actor on one connection over one read of the record. */
  async function judge(
    sharing: ConnectionSharing,
    actor: WorkspaceMembership,
    connection: RegisteredConnection,
    operation: ConnectionOperation,
  ) {
    const standing = await standingOf(sharing, connection);
    const grant = grantOf(sharing, standing, connection.id, actor.owner);
    const decision = decideConnection(
      operation,
      { owner: actor.owner, administrator: administers(actor) },
      standing,
      grant,
    );
    return { standing, grant, decision };
  }

  /** A machine caller has no connection operation, and is refused before anything is read. */
  function person(actor: WorkspaceMembership): void {
    if (actor.actorKind === 'service') throw new ConnectionRefusedError('forbidden');
  }

  /**
   * The connection `connectionId` names, when `actor` may do `operation` on it. An identifier that
   * names nothing and one the actor may not learn of are refused alike.
   */
  async function allowed(
    sharing: ConnectionSharing,
    actor: WorkspaceMembership,
    connectionId: string,
    operation: ConnectionOperation,
  ) {
    const held = await connections();
    const connection = held.find((entry) => entry.id === connectionId);
    if (connection === undefined || disconnected(sharing, actor, connection))
      throw new ConnectionRefusedError('unknown');
    const judged = await judge(sharing, actor, connection, operation);
    const again =
      operation === 'disconnect' &&
      connection.kind === 'plan' &&
      repeats(sharing, actor, connectionId);
    if (judged.decision !== 'allowed' && !again) throw new ConnectionRefusedError(judged.decision);
    return { connection, ...judged };
  }

  async function summaryOf(
    sharing: ConnectionSharing,
    actor: WorkspaceMembership,
    connection: RegisteredConnection,
  ): Promise<ConnectionSummary | undefined> {
    if (disconnected(sharing, actor, connection)) return undefined;
    const { standing, grant, decision } = await judge(sharing, actor, connection, 'detail');
    if (decision !== 'allowed') return undefined;
    const identity = { owner: actor.owner, administrator: administers(actor) };
    const owns = standing.ownership === 'personal' && standing.owner === actor.owner;
    const access = owns
      ? 'owner'
      : grant !== undefined
        ? 'grantee'
        : identity.administrator
          ? 'administrator'
          : 'member';
    return {
      id: connection.id,
      provider: connection.provider,
      kind: connection.kind,
      ownership: standing.ownership,
      access,
      canUse: decideConnection('use', identity, standing, grant) === 'allowed',
      canManage: decideConnection('disconnect', identity, standing, grant) === 'allowed',
    };
  }

  return {
    /** Refuses unless `actor` may do `operation`; answers the connection. */
    async require(
      actor: WorkspaceMembership,
      connectionId: string,
      operation: ConnectionOperation,
    ) {
      person(actor);
      const { sharing } = await load();
      const { connection } = await allowed(sharing, actor, connectionId, operation);
      return connection;
    },
    async list(actor: WorkspaceMembership): Promise<readonly ConnectionSummary[]> {
      person(actor);
      const { sharing } = await load();
      const summaries: ConnectionSummary[] = [];
      for (const connection of await connections()) {
        const summary = await summaryOf(sharing, actor, connection);
        if (summary !== undefined) summaries.push(summary);
      }
      return summaries;
    },
    async detail(actor: WorkspaceMembership, connectionId: string): Promise<ConnectionSummary> {
      person(actor);
      const { sharing } = await load();
      const { connection } = await allowed(sharing, actor, connectionId, 'detail');
      const summary = await summaryOf(sharing, actor, connection);
      if (summary === undefined) throw new ConnectionRefusedError('unknown');
      return summary;
    },
    async listGrants(
      actor: WorkspaceMembership,
      connectionId: string,
    ): Promise<{ readonly grants: readonly GrantSummary[]; readonly revision: number }> {
      person(actor);
      const { sharing } = await load();
      await allowed(sharing, actor, connectionId, 'grant.list');
      const grants = sharing.grants
        .filter((grant) => grant.connectionId === connectionId && grant.owner === actor.owner)
        .map(({ grantee, permissions, expiresAt, revision }) => ({
          grantee,
          permissions,
          expiresAt,
          revision,
        }));
      return { grants, revision: sharing.sequence };
    },
    /**
     * Creates or replaces a grant. `current` answers whether the caller is still the person who
     * asked, and is read after every other await and before each write.
     */
    async createGrant(
      actor: WorkspaceMembership,
      connectionId: string,
      input: GrantInput,
      current: () => Promise<boolean>,
    ): Promise<GrantSummary> {
      person(actor);
      // The caller may change `input` once this awaits.
      const wanted = { ...input, permissions: [...input.permissions] };
      return update(async (sharing) => {
        await allowed(sharing, actor, connectionId, 'grant.create');
        const grantee = await member(wanted.grantee);
        if (
          grantee === undefined ||
          grantee.actorKind === 'service' ||
          grantee.owner === actor.owner
        )
          throw new ConnectionRefusedError('unknown-member');
        if (!(await current())) throw new ConnectionRefusedError('identity-changed');
        const result = putGrant(sharing, {
          connectionId,
          workspace: workspaceId,
          owner: actor.owner,
          ...wanted,
        });
        if (!result.ok) throw new ConnectionRefusedError(result.reason);
        const { grantee: named, permissions, expiresAt, revision } = result.grant;
        return {
          next: result.changed ? result.sharing : sharing,
          value: { grantee: named, permissions, expiresAt, revision },
        };
      });
    },
    async revokeGrant(
      actor: WorkspaceMembership,
      connectionId: string,
      grantee: string,
      current: () => Promise<boolean>,
    ): Promise<void> {
      person(actor);
      await update(async (sharing) => {
        await allowed(sharing, actor, connectionId, 'grant.revoke');
        if (!(await current())) throw new ConnectionRefusedError('identity-changed');
        return { next: removeGrant(sharing, connectionId, grantee), value: undefined };
      });
    },
    /**
     * Refuses a member who is not the plan's holder while someone holds it, before the plan's own
     * settings routes read anything. A plan nobody holds is left to their own admission.
     */
    async requirePlanManagement(actor: WorkspaceMembership, planId: string): Promise<void> {
      person(actor);
      const { sharing } = await load();
      const standing = await standingOf(sharing, planConnection(planId));
      if (
        standing.ownership === 'personal' &&
        standing.owner !== undefined &&
        standing.owner !== actor.owner
      )
        throw new ConnectionRefusedError('forbidden');
    },
    /** Whether `actor` is who holds the signed-in plan now. */
    async holds(actor: WorkspaceMembership, planId: string): Promise<boolean> {
      person(actor);
      const { sharing } = await load();
      const standing = await standingOf(sharing, planConnection(planId));
      return standing.ownership === 'personal' && standing.owner === actor.owner;
    },
    /**
     * Records whose sign-in completed, before the account is used. A one-person home has nobody to
     * tell apart, so it starts no record: one is only kept up to date where it already exists.
     */
    async claim(connectionId: string, owner: string, atStart?: PlanHolder): Promise<void> {
      await update(async (sharing, recorded) => {
        refuseOvertaken(sharing, connectionId, owner, atStart);
        return {
          next: shared || recorded ? claimConnection(sharing, connectionId, owner) : sharing,
          value: undefined,
        };
      });
    },
    /**
     * The refusals {@link claim} would make, with nothing written: an overtaken sign-in, or a record
     * that cannot be read. A one-person home has neither to make.
     */
    async requireClaimable(connectionId: string, owner: string, atStart?: PlanHolder) {
      if (!shared) return;
      const { sharing } = await load();
      refuseOvertaken(sharing, connectionId, owner, atStart);
    },
    /** Who holds the connection now, or held it: what a sign-in is judged against when it ends. */
    async holderOf(connectionId: string): Promise<PlanHolder> {
      const { sharing } = await load();
      const held = ownershipOf(sharing, connectionId);
      return { owner: held?.owner, ended: held?.ended };
    },
    /**
     * Ends every grant of the signed-in plan, before its credential is removed. In a workspace with
     * members `actor` is judged inside the conditional write, so a sign-in recorded since they asked
     * refuses them. A one-person home has nobody to judge and passes none.
     */
    async end(actor: WorkspaceMembership | undefined, planId: string): Promise<void> {
      if (actor !== undefined) person(actor);
      await update(async (sharing, recorded) => {
        if (!shared && !recorded) return { next: sharing, value: undefined };
        if (shared) {
          if (actor === undefined) throw new ConnectionRefusedError('forbidden');
          if ((await this.current(actor)) === undefined)
            throw new ConnectionRefusedError('identity-changed');
          if (!repeats(sharing, actor, planId)) {
            const { decision } = await judge(sharing, actor, planConnection(planId), 'disconnect');
            if (decision !== 'allowed') throw new ConnectionRefusedError(decision);
          }
        }
        const owner = actor?.owner ?? homeOwner;
        return { next: endConnection(sharing, planId, owner), value: undefined };
      });
    },
    /** The member `actor` is now, or `undefined` when their membership changed or ended. */
    async current(actor: WorkspaceMembership): Promise<WorkspaceMembership | undefined> {
      const live = await member(actor.owner);
      return live !== undefined &&
        live.actorId === actor.actorId &&
        live.membershipRevision === actor.membershipRevision
        ? live
        : undefined;
    },
    /**
     * Whether a run of `runOwner` may use the personal connection now, in a workspace with members.
     * The record, the directory and the record again, so a grant, an expiry or an ownership that
     * ended while the directory answered is seen.
     */
    async mayUse(connectionId: string, runOwner: string | undefined): Promise<boolean> {
      if (runOwner === undefined) return false;
      return everyMayUse(connectionId, [runOwner]);
    },

    /**
     * Whether a run of `runOwner`'s may be told anything of the plan: it may use it now, or its own
     * disconnect ended it. To everyone else there is no plan, whatever state it is in.
     */
    async mayKnowOf(connectionId: string, runOwner: string | undefined): Promise<boolean> {
      if (runOwner === undefined) return false;
      const { sharing } = await load();
      const held = ownershipOf(sharing, connectionId);
      if (held?.ended === true) return held.owner === runOwner;
      return everyMayUse(connectionId, [runOwner]);
    },

    /**
     * Whether every one of `people` may use a personal connection now, each as a person: what a run
     * they all shaped needs before it spends it. Nobody at all is never permission. One read of the
     * record judges them together, so no grant is taken from before another was revoked.
     */
    async mayAllUse(connectionId: string, people: readonly string[]): Promise<boolean> {
      if (people.length === 0) return false;
      return everyMayUse(connectionId, people);
    },
  };
}
