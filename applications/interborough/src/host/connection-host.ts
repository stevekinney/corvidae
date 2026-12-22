/**
 * The host's composition of the connection gate (COR-3235): what `host.ts` hands the plan, Codex and
 * its route table. A host with no member directory has one person, so only the record of who signed
 * in and the grant routes are added there and nothing that worked before is gated.
 *
 * @module connection-host
 */

import {
  ANONYMOUS_LOCAL_OWNER,
  type WorkspaceMembership,
  type WorkspaceMembershipOptions,
} from '@lostgradient/bureau';
import type { ChatgptPlan, ChatgptPlanOptions } from './chatgpt-plan.ts';
import { chatgptRoutes } from './chatgpt-routes.ts';
import { createConnectionAccess } from './connection-access.ts';
import { connectionRoutes, createPlanSignIns, guardPlanRoutes } from './connection-routes.ts';
import type { HomeCredentials } from './home-credentials.ts';
import { PLAN_CONNECTION_SOURCE } from './home-credentials.ts';
import type { HostAuthority } from './host-authority.ts';

type Refuse = (request: Request) => Response | undefined;

/** What {@link createHostConnections} reads. */
export type HostConnectionsOptions = {
  readonly credentials: Pick<HomeCredentials, 'registry' | 'sharingStore'>;
  readonly workspaceId: string;
  /** Whether the host was given a member directory. */
  readonly shared: boolean;
  /** The host's member directory. */
  readonly directory: () => WorkspaceMembershipOptions;
  /** The owner of the host's own record of a run. */
  readonly runOwner: (runId: string) => Promise<string | undefined>;
  /** The plan, which is built with {@link HostConnections.planOptions}. */
  readonly plan: () => ChatgptPlan;
};

/** What the gate gives the host. */
export type HostConnections = ReturnType<typeof createHostConnections>;

/** A plan that reads as signed out: what a runtime that cannot say whose work it is gets. */
const NO_PLAN: Pick<ChatgptPlan, 'status' | 'accessToken'> = {
  status: () =>
    Promise.resolve({ available: true, pending: false, signedIn: false, models: [] as const }),
  accessToken: () => Promise.reject(new Error('The ChatGPT plan is not available here.')),
};

/** Binds the gate to an open home. */
export function createHostConnections(options: HostConnectionsOptions) {
  const { credentials, workspaceId, shared, directory, runOwner, plan } = options;
  const planId = credentials.registry.idOf(PLAN_CONNECTION_SOURCE);
  const access = createConnectionAccess({
    store: credentials.sharingStore,
    workspaceId,
    homeOwner: ANONYMOUS_LOCAL_OWNER,
    shared,
    connections: () => credentials.registry.list(),
    member: async (owner) => (await directory().resolveOwnerMembership?.(owner)) ?? null,
  });
  const signIns = createPlanSignIns(() => plan().startSignIn());

  const planOptions: Pick<ChatgptPlanOptions, 'onSignedIn' | 'mayUse'> = {
    onSignedIn: (attemptId) =>
      access.claim(planId, signIns.ownerOf(attemptId) ?? ANONYMOUS_LOCAL_OWNER),
    ...(shared
      ? {
          mayUse: async (runId: string | undefined) =>
            access.mayUse(planId, runId === undefined ? undefined : await runOwner(runId)),
        }
      : {}),
  };

  return {
    access,
    planOptions,
    /**
     * The plan as Codex sees it. Codex asks for a token outside any run, so in a workspace with
     * members nothing says whose work it is, and it uses an API key or nothing.
     */
    codexPlan: (): Pick<ChatgptPlan, 'status' | 'accessToken'> => (shared ? NO_PLAN : plan()),
    /** The plan's settings routes and the connection routes. */
    routes(parts: {
      readonly authority: Pick<HostAuthority, 'authenticate'>;
      readonly signOut: () => ReturnType<ChatgptPlan['signOut']>;
      readonly disconnectProvider: (provider: string) => Promise<unknown>;
      readonly refuse: Refuse;
      readonly refuseWrites: Refuse;
      readonly log?: ((message: string) => void) | undefined;
    }) {
      const { authority, refuse, refuseWrites, log } = parts;
      const member = async (request: Request): Promise<WorkspaceMembership | Response> => {
        const context = await authority.authenticate(request);
        if (context instanceof Response) return context;
        return context.principal?.workspace ?? new Response('Forbidden', { status: 403 });
      };
      /** Every grant ends before the credential goes: a failure here leaves the sign-in as it was. */
      const disconnectPlan = async () => {
        // A home the plan is not offered on refuses the sign-out itself and has no grant to end.
        const { available } = await plan().status();
        if (available) await access.end(planId, ANONYMOUS_LOCAL_OWNER);
        return parts.signOut();
      };
      const connection = {
        access,
        planId,
        member,
        startSignIn: (owner: string) => signIns.start(owner),
        disconnectPlan,
        disconnectProvider: parts.disconnectProvider,
        refuse,
        refuseWrites,
        log,
      };
      const settings = chatgptRoutes(
        {
          ...plan(),
          startSignIn: () => signIns.start(ANONYMOUS_LOCAL_OWNER),
          signOut: disconnectPlan,
        },
        refuseWrites,
        log,
      );
      return {
        ...(shared ? guardPlanRoutes(settings, connection) : settings),
        ...connectionRoutes(connection),
      };
    },
  };
}
