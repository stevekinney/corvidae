/**
 * The host's composition of the connection gate (COR-3235): what `host.ts` hands the plan, Codex,
 * its route table and the Bureau's operation catalog. A host with no member directory has one
 * person, so only the record of who signed in and the grant operations are added there and nothing
 * that worked before is gated.
 *
 * A disconnect and the record of who signed in take turns, so a sign-in that lands while the plan is
 * being disconnected is never recorded for a credential the sign-out then removes.
 *
 * @module connection-host
 */

import type { Principal } from '@lostgradient/backchannel';
import {
  ANONYMOUS_LOCAL_OWNER,
  type Bureau,
  type WorkspaceMembership,
  type WorkspaceMembershipOptions,
} from '@lostgradient/bureau';
import type { ChatgptPlan, ChatgptPlanOptions } from './chatgpt-plan.ts';
import { chatgptRoutes } from './chatgpt-routes.ts';
import { ConnectionRefusedError, createConnectionAccess } from './connection-access.ts';
import { connectionOperations, type ConnectionOperationsHost } from './connection-operations.ts';
import { createPlanSignIns, guardPlanRoutes } from './connection-routes.ts';
import type { HomeCredentials } from './home-credentials.ts';
import { PLAN_CONNECTION_SOURCE } from './home-credentials.ts';
import type { HostAuthority } from './host-authority.ts';
import type { HostMutationContext } from './host-mutation-context.ts';

type Refuse = (request: Request) => Response | undefined;

/** The plan's provider name in the model catalog. */
const PLAN_PROVIDER = 'chatgpt';

/** The parts of the provider settings that name a provider. */
type ProviderRows = {
  readonly providers: readonly { readonly name: string }[];
  readonly models: readonly { readonly provider: string }[];
};

/** What {@link createHostConnections} reads. */
export type HostConnectionsOptions = {
  /** The home's connection registry, and the store for its sharing record. */
  readonly credentials: Pick<HomeCredentials, 'registry' | 'sharingStore'>;
  /** The workspace whose members the gate judges. */
  readonly workspaceId: string;
  /** Whether the host was given a member directory. */
  readonly shared: boolean;
  /** The host's member directory. */
  readonly directory: () => WorkspaceMembershipOptions;
  /** The owner of the host's own record of a run. */
  readonly runOwner: (runId: string) => Promise<string | undefined>;
  /** Everyone who shaped a run, as Bureau recorded them. */
  readonly contributorsOf: Bureau['contributorsOf'];
  /** Everyone who shaped the earlier messages of the chat a run sends. */
  readonly contributorsOfContext: Bureau['contributorsOfContext'];
  /** Keeps with a run why it was refused the plan (COR-3502). */
  readonly recordRunRefusal: Bureau['recordRunRefusal'];
  /** The plan, which is built with {@link HostConnections.planOptions}. */
  readonly plan: () => ChatgptPlan;
};

/** What the run of someone who may use the plan says when the run itself may not. */
const PLAN_NOT_FOR_THIS_RUN =
  'The ChatGPT plan can’t be used for this run, because of how it was started or changed, or who has written in this chat. Start a new chat, give those people access to the plan, or choose another model.';

/** What Codex is lent of the plan. */
type CodexPlan = Pick<ChatgptPlan, 'status' | 'accessToken' | 'revision' | 'lentIdentity'>;

/** A plan that reads as signed out: what a runtime that cannot say whose work it is gets. */
const NO_PLAN: CodexPlan = {
  status: () =>
    Promise.resolve({ available: true, pending: false, signedIn: false, models: [] as const }),
  accessToken: () => Promise.reject(new Error('The ChatGPT plan is not available here.')),
  revision: () => 0,
  lentIdentity: () => Promise.resolve(undefined),
};

/** Binds the gate to an open home. */
export function createHostConnections(options: HostConnectionsOptions) {
  const { credentials, workspaceId, shared, directory, runOwner, plan } = options;
  const { contributorsOf, contributorsOfContext } = options;
  const planId = credentials.registry.idOf(PLAN_CONNECTION_SOURCE);
  const access = createConnectionAccess({
    store: credentials.sharingStore,
    workspaceId,
    homeOwner: ANONYMOUS_LOCAL_OWNER,
    shared,
    connections: () => credentials.registry.list(),
    member: async (owner) => (await directory().resolveOwnerMembership?.(owner)) ?? null,
  });
  const signIns = createPlanSignIns(
    () => plan().startSignIn(),
    // A home with one person has nobody to take it from, and a record it cannot read stops nothing.
    async () => (shared ? access.holderOf(planId) : undefined),
  );

  let line: Promise<unknown> = Promise.resolve();
  const inTurn = <Value>(work: () => Promise<Value>): Promise<Value> => {
    const next = line.then(work, work);
    line = next.catch(() => undefined);
    return next;
  };

  const planOptions: Pick<
    ChatgptPlanOptions,
    'onSignedIn' | 'mayUse' | 'mayKnow' | 'refusalMessage'
  > = {
    onSignedIn: (attemptId, saved) =>
      inTurn(async () => {
        const begun = signIns.of(attemptId);
        const owner = begun?.owner ?? ANONYMOUS_LOCAL_OWNER;
        // Before the read-back is judged: a sign-in someone else overtook is refused either way.
        await access.requireClaimable(planId, owner, begun?.atStart);
        const held = await saved();
        if (held === undefined) return 'unconfirmed';
        // A disconnect took its turn first and removed what this sign-in saved.
        if (!held) throw new ConnectionRefusedError('ended');
        await access.claim(planId, owner, begun?.atStart);
        return undefined;
      }),
    ...(shared
      ? {
          mayUse: async (runId: string | undefined) => {
            if (runId === undefined) return false;
            return (await readTwice(() => allowedToShape(runId))) !== undefined;
          },
          mayKnow: async (runId: string | undefined) =>
            runId !== undefined && access.mayKnowOf(planId, await runOwner(runId)),
          refusalMessage: async (runId: string | undefined) => {
            const owner = runId === undefined ? undefined : await runOwner(runId);
            // Only one who may use the plan is told why their run may not: to anyone else it is
            // not theirs to know of. So is the reason kept with the run (COR-3502), for a run
            // that says nothing where it was started.
            if (runId === undefined || !(await access.mayUse(planId, owner))) return undefined;
            options.recordRunRefusal(runId, 'plan-not-for-this-run');
            return PLAN_NOT_FOR_THIS_RUN;
          },
        }
      : {}),
  };

  /**
   * What `read` answers twice, the same both times: its reads are several, so whatever changed while
   * the first was made is seen by the second, and both held at one moment between them.
   */
  async function readTwice(
    read: () => Promise<readonly string[] | undefined>,
  ): Promise<readonly string[] | undefined> {
    const first = await read();
    if (first === undefined) return undefined;
    const second = await read();
    return second?.join('\n') === first.join('\n') ? second : undefined;
  }

  /**
   * Run `runId`'s owner and everyone who shaped it or the chat it sends, when they are all known
   * and somebody is named for the run; otherwise `undefined`. On a home with one person Bureau names
   * nobody but them, or an API key that set the work off or changed it.
   */
  async function shapersOf(runId: string): Promise<readonly string[] | undefined> {
    const [shaped, chat] = await Promise.all([contributorsOf(runId), contributorsOfContext(runId)]);
    if (!shaped.known || !chat.known) return undefined;
    if (shared && shaped.people.length === 0) return undefined;
    // No membership resolves from '', so a run nobody owns is refused with everyone else's check.
    const owner = (await runOwner(runId)) ?? '';
    return [...new Set([owner, ...shaped.people, ...chat.people])].toSorted();
  }

  /** {@link shapersOf}, when each may use the plan now; otherwise `undefined`. */
  async function allowedToShape(runId: string): Promise<readonly string[] | undefined> {
    const everyone = await shapersOf(runId);
    if (everyone === undefined) return undefined;
    return (await access.mayAllUse(planId, everyone)) ? everyone : undefined;
  }

  let served: ConnectionOperationsHost | undefined;

  const planRow = (row: { readonly provider: string }) => row.provider === PLAN_PROVIDER;

  /** Whether `actor` may use the plan now, which is who may read anything about it. */
  const ownerMayUse = async (owner: string) => {
    try {
      return await access.mayUse(planId, owner);
    } catch {
      return false;
    }
  };
  const mayRead = async (actor: WorkspaceMembership | undefined) =>
    actor !== undefined && (await ownerMayUse(actor.owner));

  return {
    access,
    planOptions,
    /**
     * Everyone whose work is in a run, its owner included, or `undefined` when that isn't known: a
     * paired Worker answers only for the person who paired it (COR-3669).
     */
    peopleOf: (runId: string) => readTwice(() => shapersOf(runId)),
    /**
     * The catalog rows withheld from a caller: the plan's, from everyone who may not use it. A
     * home with one person withholds nothing.
     */
    hiddenModels: async (principal: Principal) => {
      if (!shared) return undefined;
      const actor = principal.method === 'unauthenticated' ? undefined : principal.workspace;
      return (await mayRead(actor)) ? undefined : planRow;
    },
    /**
     * Who may be told why a run was refused the plan (COR-3502): whoever may use it now. A home
     * with one person records no such reason.
     */
    readsRunRefusals: async (principal: Principal) =>
      shared &&
      (await mayRead(principal.method === 'unauthenticated' ? undefined : principal.workspace)),
    /** The same, for Bureau's own lookups, which know only whom they act for. */
    hiddenModelsOfOwner: async (owner: string) => {
      if (!shared || (await ownerMayUse(owner))) return undefined;
      return planRow;
    },
    /** The provider settings as `request`'s caller reads them: without a plan it may not use. */
    async providersSeenBy<Snapshot extends ProviderRows>(
      request: Request,
      snapshot: Snapshot,
      authority: Pick<HostAuthority, 'authenticate'>,
    ): Promise<Snapshot> {
      if (!shared) return snapshot;
      const context = await authority.authenticate(request);
      const actor = context instanceof Response ? undefined : context.principal?.workspace;
      if (await mayRead(actor)) return snapshot;
      return {
        ...snapshot,
        providers: snapshot.providers.filter((provider) => provider.name !== PLAN_PROVIDER),
        models: snapshot.models.filter((row) => !planRow(row)),
      };
    },
    /**
     * The plan as Codex sees it. Codex asks for a token outside any run, so in a workspace with
     * members nothing says whose work it is, and it uses an API key or nothing.
     */
    codexPlan: (): CodexPlan => (shared ? NO_PLAN : plan()),
    /** The connection operations. They answer once {@link routes} has bound what they act on. */
    operations: () =>
      connectionOperations(() => {
        if (served === undefined) throw new ConnectionRefusedError('unreadable');
        return served;
      }),
    /** The plan's settings routes, and binds what the connection operations act on. */
    routes(parts: {
      readonly authority: Pick<HostAuthority, 'authenticate'>;
      readonly signOut: () => ReturnType<ChatgptPlan['signOut']>;
      readonly disconnectProvider: (
        provider: string,
        context: HostMutationContext,
      ) => Promise<unknown>;
      readonly refuse: Refuse;
      readonly refuseWrites: Refuse;
      readonly log?: ((message: string) => void) | undefined;
    }) {
      const { authority, refuseWrites, log } = parts;
      const member = async (request: Request): Promise<WorkspaceMembership | Response> => {
        const context = await authority.authenticate(request);
        if (context instanceof Response) return context;
        return context.principal?.workspace ?? new Response('Forbidden', { status: 403 });
      };
      /**
       * Every grant ends before the credential goes, and `actor` is judged by the same write. A
       * record this host cannot read is left as it is and holds up no removal: the gate lets only
       * an administrator, or the one person of a home, reach this over such a record.
       */
      const disconnectPlan = (actor: WorkspaceMembership | undefined) =>
        inTurn(async () => {
          // A home the plan is not offered on refuses the sign-out itself and has no grant to end.
          const { available } = await plan().status();
          if (available) {
            try {
              await access.end(actor, planId);
            } catch (error) {
              if (!(error instanceof ConnectionRefusedError && error.code === 'unreadable'))
                throw error;
            }
          }
          return parts.signOut();
        });
      served = {
        access,
        planId,
        planOffered: async () => {
          const { available } = await plan().attemptStatus();
          return available;
        },
        signIns,
        disconnectPlan,
        disconnectProvider: parts.disconnectProvider,
        current: (actor) => access.current(actor),
      };
      const settings = chatgptRoutes(
        {
          ...plan(),
          // A home with one person has no other holder to take the plan from.
          startSignIn: () => signIns.start(ANONYMOUS_LOCAL_OWNER, undefined),
          // A home with one person has nobody to judge.
          signOut: async (request) => {
            if (!shared) return disconnectPlan(undefined);
            const actor = await member(request);
            if (actor instanceof Response) throw new ConnectionRefusedError('forbidden');
            return disconnectPlan(actor);
          },
        },
        refuseWrites,
        log,
      );
      return shared
        ? guardPlanRoutes(settings, {
            access,
            planId,
            member,
            signIns,
            withoutAccess: async (actor) => {
              const status = await plan().attemptStatus();
              // A home the plan is not offered on says so to everyone, and holds no account.
              if (!status.available) return status;
              // The caller's own sign-in under way, and nothing of anyone else's.
              const own =
                status.attempt !== undefined &&
                signIns.of(status.attempt.id)?.owner === actor.owner;
              return {
                available: true,
                pending: own && status.pending,
                signedIn: false,
                ...(own ? { attempt: status.attempt } : {}),
                models: [],
              };
            },
            refuseWrites,
            log,
          })
        : settings;
    },
  };
}
