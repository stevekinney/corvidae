/**
 * The plan's settings routes (`/host/chatgpt*`) behind the connection gate (COR-3235). The
 * connections themselves are operations on the host's catalog (`connection-operations.ts`).
 *
 * The caller and the workspace come from the host's verified membership, never from the request.
 *
 * @module connection-routes
 */

import type { WorkspaceMembership } from '@lostgradient/bureau';

import { ChatgptUnavailableError, type ChatgptPlan } from './chatgpt-plan.ts';
import {
  administers,
  ConnectionRefusedError,
  type ConnectionAccess,
  type ConnectionRefusal,
  type PlanHolder,
} from './connection-access.ts';
import { unexpectedJsonRouteFailure } from './json-route-failure.ts';

type Refuse = (request: Request) => Response | undefined;

const STATUSES: Readonly<Record<ConnectionRefusal, number>> = {
  forbidden: 403,
  'identity-changed': 403,
  unknown: 404,
  'not-shareable': 409,
  conflict: 409,
  ended: 409,
  limit: 409,
  'unknown-member': 400,
  unreadable: 503,
};

/** The answer to a refused operation: its code and nothing else. */
export const refusal = (code: ConnectionRefusal) =>
  Response.json({ error: code }, { status: STATUSES[code] });

/**
 * The plan's sign-ins, each remembered by who started it, so the one that completes belongs to that
 * member, and by who held the plan when they asked, so a late one takes it from nobody. Held in
 * memory, as the pending sign-in itself is.
 */
export function createPlanSignIns(
  start: ChatgptPlan['startSignIn'],
  holder: () => Promise<PlanHolder | undefined>,
) {
  const starters = new Map<string, { owner: string; atStart: PlanHolder | undefined }>();
  return {
    /**
     * Read before the caller is judged, so the permission and the sign-in's record of who held the
     * plan speak of one moment: a claim that lands after it refuses this sign-in's own.
     */
    holder,
    async start(owner: string, atStart: PlanHolder | undefined) {
      const begun = await start();
      starters.set(begun.attemptId, { owner, atStart });
      return begun;
    },
    of: (attemptId: string) => starters.get(attemptId),
  };
}

/** What starts a member's sign-in: see {@link createPlanSignIns}. */
type PlanSignIns = Pick<ReturnType<typeof createPlanSignIns>, 'holder' | 'start'>;

type Handler = (request: Request) => Response | Promise<Response>;

const PLAN_ROUTE = '/host/chatgpt';

/** What {@link guardPlanRoutes} reads. */
export type PlanRouteGuardOptions = {
  /** The gate that says who holds the plan. */
  readonly access: ConnectionAccess;
  /** The signed-in plan's connection identifier. */
  readonly planId: string;
  /** The verified member making the request, or the refusal its credential earned. */
  readonly member: (request: Request) => Promise<WorkspaceMembership | Response>;
  /** The plan's sign-ins. */
  readonly signIns: PlanSignIns;
  /** The plan's status as someone who does not hold it reads it. */
  readonly withoutAccess: (actor: WorkspaceMembership) => ReturnType<ChatgptPlan['status']>;
  /** The refusal for a request that may not write, or `undefined` to let it through. */
  readonly refuseWrites: Refuse;
  /** Receives a line for each unexpected failure. */
  readonly log?: ((message: string) => void) | undefined;
};

/**
 * The plan's settings routes (`chatgpt-routes.ts`) behind the gate, for a workspace with members.
 * Only the holder reads the plan's account. Anyone else is answered as though nobody had signed in:
 * its status is empty, and a sign-out of another's plan answers as a sign-out of none does and
 * changes nothing. Starting a sign-in over another's plan is refused. A sign-in is recorded as its
 * starter's, and a sign-out is judged again by the write that ends the grants
 * (`connection-host.ts`).
 */
export function guardPlanRoutes<Routes extends Record<string, Record<string, Handler>>>(
  routes: Routes,
  options: PlanRouteGuardOptions,
): Record<string, Record<string, Handler>> {
  /** A record this host cannot read holds up no removal by an administrator. */
  const require = async (actor: WorkspaceMembership, method: string) => {
    try {
      await options.access.requirePlanManagement(actor, options.planId);
    } catch (error) {
      const removal =
        method === 'DELETE' &&
        error instanceof ConnectionRefusedError &&
        error.code === 'unreadable' &&
        administers(actor);
      if (!removal) throw error;
    }
  };

  const answered = async (body: unknown) =>
    Response.json(body, { headers: { 'cache-control': 'no-store' } });

  /** The status: the account's for its holder, and nothing of it for anyone else. */
  const status = async (request: Request, actor: WorkspaceMembership, handler: Handler) => {
    if (await options.access.holds(actor, options.planId)) {
      const response = await handler(request);
      // The holder may have changed while the answer was made.
      if (await options.access.holds(actor, options.planId)) return response;
    }
    return answered(await options.withoutAccess(actor));
  };

  const guard =
    (method: string, path: string, handler: Handler): Handler =>
    async (request) => {
      const actor = await options.member(request);
      if (actor instanceof Response) return actor;
      try {
        if (path === PLAN_ROUTE && method === 'GET') return await status(request, actor, handler);
        const atStart = method === 'POST' ? await options.signIns.holder() : undefined;
        try {
          await require(actor, method);
        } catch (error) {
          // Another member holds the plan: there is none of the caller's to read or end. Only
          // starting a sign-in is refused, since it would take the plan over.
          const another =
            actor.actorKind !== 'service' &&
            method !== 'POST' &&
            error instanceof ConnectionRefusedError &&
            error.code === 'forbidden';
          if (!another) throw error;
          if (method === 'GET') return answered(null);
          return (
            options.refuseWrites(request) ??
            answered(
              path === PLAN_ROUTE ? { revocation: 'already_invalid', clearedLocally: true } : {},
            )
          );
        }
        if (method === 'POST')
          return (
            options.refuseWrites(request) ??
            answered(await options.signIns.start(actor.owner, atStart))
          );
        return await handler(request);
      } catch (error) {
        if (error instanceof ConnectionRefusedError) return refusal(error.code);
        if (error instanceof ChatgptUnavailableError)
          return Response.json({ error: 'locked', reason: error.reason }, { status: 403 });
        return unexpectedJsonRouteFailure({
          log: options.log,
          method,
          route: path,
          message: 'The ChatGPT sign-in could not be changed.',
        });
      }
    };
  return Object.fromEntries(
    Object.entries(routes).map(([path, methods]) => [
      path,
      Object.fromEntries(
        Object.entries(methods).map(([method, handler]) => [method, guard(method, path, handler)]),
      ),
    ]),
  );
}
