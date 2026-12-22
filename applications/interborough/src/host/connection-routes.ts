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
 * member. Held in memory, as the pending sign-in itself is.
 */
export function createPlanSignIns(start: ChatgptPlan['startSignIn']) {
  const starters = new Map<string, string>();
  return {
    async start(owner: string) {
      const begun = await start();
      starters.set(begun.attemptId, owner);
      return begun;
    },
    ownerOf: (attemptId: string): string | undefined => starters.get(attemptId),
  };
}

type Handler = (request: Request) => Response | Promise<Response>;

/** What {@link guardPlanRoutes} reads. */
export type PlanRouteGuardOptions = {
  readonly access: ConnectionAccess;
  /** The signed-in plan's connection identifier. */
  readonly planId: string;
  /** The verified member making the request, or the refusal its credential earned. */
  readonly member: (request: Request) => Promise<WorkspaceMembership | Response>;
  /** Starts the plan's sign-in as `owner`. */
  readonly startSignIn: (owner: string) => ReturnType<ChatgptPlan['startSignIn']>;
  readonly refuseWrites: Refuse;
  readonly log?: ((message: string) => void) | undefined;
};

/**
 * The plan's settings routes (`chatgpt-routes.ts`) behind the gate, for a workspace with members:
 * while one member holds the plan, no other reads it, signs it in again or signs it out, an
 * administrator included. A sign-in is recorded as its starter's. A sign-out is judged again by the
 * write that ends the grants (`connection-host.ts`).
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

  const guard =
    (method: string, path: string, handler: Handler): Handler =>
    async (request) => {
      const actor = await options.member(request);
      if (actor instanceof Response) return actor;
      try {
        await require(actor, method);
        if (method === 'POST')
          return (
            options.refuseWrites(request) ??
            Response.json(await options.startSignIn(actor.owner), {
              headers: { 'cache-control': 'no-store' },
            })
          );
        const response = await handler(request);
        // The holder may have changed while the answer was made.
        if (method === 'GET') await require(actor, method);
        return response;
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
