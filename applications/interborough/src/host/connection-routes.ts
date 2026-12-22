/**
 * The host's routes for the workspace's model connections (COR-3235):
 *
 * - `GET /host/connections` answers `{ connections }`, those the caller may see.
 * - `GET /host/connections/:id` answers one. An identifier that names nothing and one the caller may
 *   not learn of answer the same 404.
 * - `POST /host/connections/:id/authorize` starts the signed-in plan's sign-in and answers
 *   `{ authorizationUrl, attemptId }`. A provider key is set in the provider settings instead.
 * - `DELETE /host/connections/:id` disconnects it. The plan's grants end before its sign-out.
 * - `GET` and `POST /host/connections/:id/grants` list and set a personal connection's grants, and
 *   `DELETE /host/connections/:id/grants/:grantee` revokes one.
 *
 * Using a connection is not a route: the plan's dispatch asks the same gate (`connection-access.ts`).
 * All are `private-owned`: any current member reaches them, the gate decides, and a machine caller
 * is refused. The caller and the workspace come from the host's verified membership, never from the
 * request, and an answer is withheld when the caller's identity changed while it was made.
 *
 * @module connection-routes
 */

import type { WorkspaceMembership } from '@lostgradient/bureau';
import { z } from 'zod';

import { ChatgptUnavailableError, type ChatgptPlan } from './chatgpt-plan.ts';
import {
  ConnectionRefusedError,
  type ConnectionAccess,
  type ConnectionRefusal,
} from './connection-access.ts';
import { unexpectedJsonRouteFailure } from './json-route-failure.ts';

const HOST_CONNECTIONS_ROUTE = '/host/connections';
const ONE = '/host/connections/:id';
const AUTHORIZE = '/host/connections/:id/authorize';
const GRANTS = '/host/connections/:id/grants';
const ONE_GRANT = '/host/connections/:id/grants/:grantee';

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

const grantSchema = z.strictObject({
  grantee: z.string().min(1).max(512),
  permissions: z.array(z.enum(['use', 'view'])).min(1),
  expiresAt: z.int().nonnegative().nullable().default(null),
  expectedRevision: z.int().positive().nullable().default(null),
});

/** What {@link connectionRoutes} reads. */
export type ConnectionRoutesOptions = {
  readonly access: ConnectionAccess;
  /** The signed-in plan's connection identifier. */
  readonly planId: string;
  /** The verified member making the request, or the refusal its credential earned. */
  readonly member: (request: Request) => Promise<WorkspaceMembership | Response>;
  /** Starts the plan's sign-in as `owner`. */
  readonly startSignIn: (owner: string) => ReturnType<ChatgptPlan['startSignIn']>;
  /** Ends the plan's grants and signs it out. */
  readonly disconnectPlan: () => ReturnType<ChatgptPlan['signOut']>;
  /** Removes a provider key, which every member shares. */
  readonly disconnectProvider: (provider: string) => Promise<unknown>;
  readonly refuse: Refuse;
  readonly refuseWrites: Refuse;
  readonly log?: ((message: string) => void) | undefined;
};

const refusal = (code: ConnectionRefusal | 'invalid' | 'configure-in-provider-settings') =>
  Response.json(
    { error: code },
    {
      status:
        code === 'invalid' ? 400 : code === 'configure-in-provider-settings' ? 409 : STATUSES[code],
    },
  );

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

/**
 * The plan's settings routes (`chatgpt-routes.ts`) behind the gate, for a workspace with members:
 * while one member holds the plan, no other reads it, signs it in again or signs it out, an
 * administrator included. A sign-in is recorded as its starter's.
 */
export function guardPlanRoutes<Routes extends Record<string, Record<string, Handler>>>(
  routes: Routes,
  options: Pick<
    ConnectionRoutesOptions,
    'access' | 'planId' | 'member' | 'startSignIn' | 'refuseWrites' | 'log'
  >,
): Record<string, Record<string, Handler>> {
  const guard =
    (method: string, path: string, handler: Handler): Handler =>
    async (request) => {
      const actor = await options.member(request);
      if (actor instanceof Response) return actor;
      try {
        await options.access.requirePlanManagement(actor, options.planId);
        const response =
          method === 'POST'
            ? (options.refuseWrites(request) ??
              Response.json(await options.startSignIn(actor.owner), {
                headers: { 'cache-control': 'no-store' },
              }))
            : await handler(request);
        // The holder may have changed while the answer was made.
        if (method === 'GET') await options.access.requirePlanManagement(actor, options.planId);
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

/** The routes to merge into the host's `routes`. Each runs the guard first. */
export function connectionRoutes(options: ConnectionRoutesOptions) {
  const { access, planId, member, startSignIn, disconnectPlan, disconnectProvider, log } = options;

  /** Runs `work` as the verified member and answers with what it made. */
  async function respond(
    request: Request,
    route: string,
    work: (actor: WorkspaceMembership, current: () => Promise<boolean>) => Promise<unknown>,
  ): Promise<Response> {
    const actor = await member(request);
    if (actor instanceof Response) return actor;
    const current = async () => {
      const now = await member(request);
      return (
        !(now instanceof Response) &&
        now.workspaceId === actor.workspaceId &&
        now.actorId === actor.actorId &&
        now.owner === actor.owner &&
        now.membershipRevision === actor.membershipRevision
      );
    };
    try {
      const result = await work(actor, current);
      // A session or a membership that changed while the answer was made discards it.
      if (!(await current())) return refusal('identity-changed');
      return result instanceof Response
        ? result
        : Response.json(result, { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      if (error instanceof ConnectionRefusedError) return refusal(error.code);
      if (error instanceof ChatgptUnavailableError)
        return Response.json({ error: 'locked', reason: error.reason }, { status: 403 });
      // Nothing from the failure is repeated: it may hold a path or a value.
      return unexpectedJsonRouteFailure({
        log,
        method: request.method,
        route,
        message: 'The connection could not be changed.',
      });
    }
  }

  const stillCurrent = async (current: () => Promise<boolean>) => {
    if (!(await current())) throw new ConnectionRefusedError('identity-changed');
  };

  return {
    [HOST_CONNECTIONS_ROUTE]: {
      GET: (request: Request) =>
        options.refuse(request) ??
        respond(request, HOST_CONNECTIONS_ROUTE, async (actor) => ({
          connections: await access.list(actor),
        })),
    },
    [ONE]: {
      GET: (request: Bun.BunRequest<typeof ONE>) =>
        options.refuse(request) ??
        respond(request, ONE, (actor) => access.detail(actor, request.params.id)),
      DELETE: (request: Bun.BunRequest<typeof ONE>) =>
        options.refuseWrites(request) ??
        respond(request, ONE, async (actor, current) => {
          const connection = await access.require(actor, request.params.id, 'disconnect');
          await stillCurrent(current);
          if (connection.id === planId) return disconnectPlan();
          await disconnectProvider(connection.provider);
          return {};
        }),
    },
    [AUTHORIZE]: {
      POST: (request: Bun.BunRequest<typeof AUTHORIZE>) =>
        options.refuseWrites(request) ??
        respond(request, AUTHORIZE, async (actor, current) => {
          const connection = await access.require(actor, request.params.id, 'authorize');
          if (connection.id !== planId) return refusal('configure-in-provider-settings');
          await stillCurrent(current);
          return startSignIn(actor.owner);
        }),
    },
    [GRANTS]: {
      GET: (request: Bun.BunRequest<typeof GRANTS>) =>
        options.refuse(request) ??
        respond(request, GRANTS, async (actor) => ({
          grants: await access.listGrants(actor, request.params.id),
        })),
      POST: (request: Bun.BunRequest<typeof GRANTS>) =>
        options.refuseWrites(request) ??
        respond(request, GRANTS, async (actor, current) => {
          const body = grantSchema.safeParse(await request.json().catch(() => undefined));
          if (!body.success) return refusal('invalid');
          return access.createGrant(actor, request.params.id, body.data, current);
        }),
    },
    [ONE_GRANT]: {
      DELETE: (request: Bun.BunRequest<typeof ONE_GRANT>) =>
        options.refuseWrites(request) ??
        respond(request, ONE_GRANT, async (actor, current) => {
          await access.revokeGrant(actor, request.params.id, request.params.grantee, current);
          return {};
        }),
    },
  };
}
