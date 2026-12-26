/**
 * The workspace's model connections on the host's operation catalog (COR-3235), served with the
 * Bureau's operations at `/bureau/jsonrpc` and `/jsonrpc`:
 *
 * - `interborough.connections.list` and `.get` answer the connections the caller may see. An
 *   identifier that names nothing and one the caller may not learn of are the same `NotFound`.
 * - `.authorize` starts the signed-in plan's sign-in. A provider key is set in the provider
 *   settings instead.
 * - `.disconnect` removes it. The plan's grants end before its sign-out. A shared key is removed as
 *   the provider settings remove it, under the caller's own mutation context.
 * - `.grants.list`, `.create` and `.revoke` manage a personal connection's grants.
 *
 * Using a connection is not an operation: the plan's dispatch asks the same gate
 * (`connection-access.ts`). Any current member reaches these, the gate decides, and a machine
 * caller is refused. The caller and the workspace come from the verified principal, never from the
 * input.
 *
 * A read is withheld when the caller's membership changed while it was answered. A change is judged
 * again immediately before its write, and once written it is answered as written.
 *
 * @module connection-operations
 */

import { defineOperation, type Principal } from '@lostgradient/backchannel';
import { authorizeWorkspaceClass, type WorkspaceMembership } from '@lostgradient/bureau';
import { z } from 'zod';

import { ChatgptUnavailableError, type ChatgptPlan } from './chatgpt-plan.ts';
import {
  ConnectionRefusedError,
  type ConnectionAccess,
  type ConnectionSummary,
} from './connection-access.ts';
import type { createPlanSignIns } from './connection-routes.ts';
import {
  createHostMutationContext,
  HostMutationError,
  type HostMutationContext,
} from './host-mutation-context.ts';

/** What {@link connectionOperations} reads, asked on each call: the home is open by then. */
export type ConnectionOperationsHost = {
  /** The gate every operation asks first. */
  readonly access: ConnectionAccess;
  /** The signed-in plan's connection identifier. */
  readonly planId: string;
  /** Whether this host offers the plan: a hosted one (COR-3303) and a remote home do not. */
  readonly planOffered: () => Promise<boolean>;
  /** The plan's sign-ins: see `createPlanSignIns`. */
  readonly signIns: Pick<ReturnType<typeof createPlanSignIns>, 'holder' | 'start'>;
  /** Ends the plan's grants and signs it out, judging `actor` as it does. */
  readonly disconnectPlan: (
    actor: WorkspaceMembership | undefined,
  ) => ReturnType<ChatgptPlan['signOut']>;
  /** Removes a provider key, which every member shares. */
  readonly disconnectProvider: (provider: string, context: HostMutationContext) => Promise<unknown>;
  /** The member `actor` is now, or `undefined` when their membership changed or ended. */
  readonly current: (actor: WorkspaceMembership) => Promise<WorkspaceMembership | undefined>;
};

const notFound = () => ({ code: 'NotFound' as const, message: 'Connection not found', data: {} });
const forbidden = () => ({ code: 'Forbidden' as const, message: 'Not allowed', data: {} });
const conflict = (reason: string) => ({
  code: 'Conflict' as const,
  message: 'The connection could not be changed.',
  data: { reason },
});
const invalid = (field: string, message: string) => ({
  code: 'InvalidParams' as const,
  message,
  data: { issues: [{ path: field, message }] },
});

/** The fault a refusal is answered with. Nothing of a failure's own text is repeated. */
function faultOf(error: unknown): unknown {
  // A fault this module raised itself is already the answer.
  if (typeof error === 'object' && error !== null && !(error instanceof Error) && 'code' in error)
    return error;
  if (error instanceof ConnectionRefusedError) {
    if (error.code === 'unknown') return notFound();
    if (error.code === 'forbidden' || error.code === 'identity-changed') return forbidden();
    if (error.code === 'unknown-member') return invalid('grantee', 'Not a member to grant to');
    if (error.code === 'unreadable')
      return {
        code: 'Unavailable' as const,
        message: 'The sharing record cannot be read by this host.',
        data: {},
      };
    return conflict(error.code);
  }
  if (error instanceof HostMutationError)
    return error.code === 'forbidden' ? forbidden() : conflict(error.code);
  if (error instanceof ChatgptUnavailableError) return conflict(`locked:${error.reason}`);
  return {
    code: 'EngineFailure' as const,
    message: 'The connection could not be changed.',
    data: {},
  };
}

const connectionId = z.string().min(1).max(512);
const grantee = z.string().min(1).max(512);
const permissions = z.array(z.enum(['use', 'view'])).min(1);

const summary = z.strictObject({
  id: z.string(),
  provider: z.string(),
  kind: z.enum(['api-key', 'plan']),
  ownership: z.enum(['personal', 'shared']),
  access: z.enum(['owner', 'grantee', 'administrator', 'member']),
  canUse: z.boolean(),
  canManage: z.boolean(),
});

const grantSummary = z.strictObject({
  grantee: z.string(),
  permissions: z.array(z.enum(['use', 'view'])),
  expiresAt: z.number().nullable(),
  revision: z.number(),
});

const behavior = { read: { kind: 'read' as const }, command: { kind: 'command' as const } };
const served = {
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  access: { kind: 'authenticated' },
  mcpExposable: false,
  discoverable: true,
  transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
  authorize: async ({ principal }: { readonly principal: Principal }) =>
    authorizeWorkspaceClass('private-owned', principal),
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'Conflict',
    'Unavailable',
    'EngineFailure',
  ],
} as const;

/** The verified member behind `principal`. */
function memberOf(principal: Principal): WorkspaceMembership {
  const member = principal.method === 'unauthenticated' ? undefined : principal.workspace;
  if (member === undefined) throw forbidden();
  return member;
}

/** The connection operations over `host`. */
export function connectionOperations(host: () => ConnectionOperationsHost) {
  const answering = async <Value>(work: () => Promise<Value>): Promise<Value> => {
    try {
      return await work();
    } catch (error) {
      throw faultOf(error);
    }
  };

  /** Whether the caller is still the member who asked. */
  const stillCurrent = (actor: WorkspaceMembership) => async () =>
    (await host().current(actor)) !== undefined;

  /** A read, withheld when the caller's membership changed while it was answered. */
  const reading = <Value>(
    principal: Principal,
    work: (actor: WorkspaceMembership) => Promise<Value>,
  ): Promise<Value> =>
    answering(async () => {
      const actor = memberOf(principal);
      const result = await work(actor);
      if (!(await stillCurrent(actor)())) throw new ConnectionRefusedError('identity-changed');
      return result;
    });

  /** Refuses a change whose caller is no longer the member who asked. */
  const confirm = async (actor: WorkspaceMembership) => {
    if (!(await stillCurrent(actor)())) throw new ConnectionRefusedError('identity-changed');
  };

  /** `connection` as it can be used here: nobody uses the plan where the host does not offer it. */
  const usableHere = async (connection: ConnectionSummary): Promise<ConnectionSummary> =>
    connection.id === host().planId && connection.canUse && !(await host().planOffered())
      ? { ...connection, canUse: false }
      : connection;

  return [
    defineOperation({
      ...served,
      name: 'interborough.connections.list',
      summary: 'List the model connections you may see.',
      behavior: behavior.read,
      destructive: false,
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ connections: z.array(summary) }),
      invoke: ({ principal }) =>
        reading(principal, async (actor) => {
          const listed = await host().access.list(actor);
          return { connections: await Promise.all(listed.map(usableHere)) };
        }),
    }),
    defineOperation({
      ...served,
      name: 'interborough.connections.get',
      summary: 'Read one model connection.',
      behavior: behavior.read,
      destructive: false,
      inputSchema: z.strictObject({ connectionId }),
      outputSchema: summary,
      invoke: ({ input, principal }) =>
        reading(principal, async (actor) =>
          usableHere(await host().access.detail(actor, input.connectionId)),
        ),
    }),
    defineOperation({
      ...served,
      name: 'interborough.connections.authorize',
      summary: 'Start signing a model connection in.',
      behavior: behavior.command,
      destructive: true,
      inputSchema: z.strictObject({ connectionId }),
      outputSchema: z.strictObject({ authorizationUrl: z.string(), attemptId: z.string() }),
      invoke: ({ input, principal }) =>
        answering(async () => {
          const actor = memberOf(principal);
          const atStart = await host().signIns.holder();
          const connection = await host().access.require(actor, input.connectionId, 'authorize');
          if (connection.id !== host().planId) throw conflict('configure-in-provider-settings');
          await confirm(actor);
          const begun = await host().signIns.start(actor.owner, atStart);
          return { authorizationUrl: begun.authorizationUrl, attemptId: begun.attemptId };
        }),
    }),
    defineOperation({
      ...served,
      name: 'interborough.connections.disconnect',
      summary: 'Disconnect a model connection.',
      behavior: behavior.command,
      destructive: true,
      inputSchema: z.strictObject({
        connectionId,
        /** A shared key is removed as a provider setting is: with these two. */
        operationId: z.string().min(1).max(128).optional(),
        expectedRevision: z.string().min(1).max(4096).nullable().optional(),
      }),
      outputSchema: z.strictObject({ disconnected: z.literal(true) }),
      invoke: ({ input, principal }) =>
        answering(async () => {
          const actor = memberOf(principal);
          // Judged before anything is done, so a caller learns of no connection by disconnecting.
          const connection = await host().access.require(actor, input.connectionId, 'disconnect');
          if (connection.id === host().planId) {
            await host().disconnectPlan(actor);
            return { disconnected: true as const };
          }
          const { operationId, expectedRevision } = input;
          if (operationId === undefined || expectedRevision === undefined)
            throw invalid('operationId', 'A shared key needs operationId and expectedRevision');
          const context = createHostMutationContext(actor, { operationId, expectedRevision }, () =>
            host().current(actor),
          );
          await host().disconnectProvider(connection.provider, context);
          return { disconnected: true as const };
        }),
    }),
    defineOperation({
      ...served,
      name: 'interborough.connections.grants.list',
      summary: 'List who you have let use a connection.',
      behavior: behavior.read,
      destructive: false,
      inputSchema: z.strictObject({ connectionId }),
      outputSchema: z.strictObject({
        grants: z.array(grantSummary),
        revision: z
          .int()
          .nonnegative()
          .describe('What a new grant names as `expectedRevision`: the record as read here.'),
      }),
      invoke: ({ input, principal }) =>
        reading(principal, async (actor) => {
          const { grants, revision } = await host().access.listGrants(actor, input.connectionId);
          return {
            grants: grants.map((grant) => ({ ...grant, permissions: [...grant.permissions] })),
            revision,
          };
        }),
    }),
    defineOperation({
      ...served,
      name: 'interborough.connections.grants.create',
      summary: 'Let a member see or use your connection.',
      behavior: behavior.command,
      destructive: true,
      inputSchema: z.strictObject({
        connectionId,
        grantee,
        permissions,
        expiresAt: z.int().nonnegative().nullable().default(null),
        expectedRevision: z.int().nonnegative().nullable().default(null),
      }),
      outputSchema: grantSummary,
      invoke: ({ input, principal }) =>
        answering(async () => {
          const actor = memberOf(principal);
          const { connectionId: id, ...wanted } = input;
          // Judged first, so only one who may share the plan is told it is not offered here.
          await host().access.require(actor, id, 'grant.create');
          if (id === host().planId && !(await host().planOffered()))
            throw new ChatgptUnavailableError();
          const made = await host().access.createGrant(actor, id, wanted, stillCurrent(actor));
          return { ...made, permissions: [...made.permissions] };
        }),
    }),
    defineOperation({
      ...served,
      name: 'interborough.connections.grants.revoke',
      summary: 'Take back what you let a member do.',
      behavior: behavior.command,
      destructive: true,
      inputSchema: z.strictObject({ connectionId, grantee }),
      outputSchema: z.strictObject({ revoked: z.literal(true) }),
      invoke: ({ input, principal }) =>
        answering(async () => {
          const actor = memberOf(principal);
          await host().access.revokeGrant(
            actor,
            input.connectionId,
            input.grantee,
            stillCurrent(actor),
          );
          return { revoked: true as const };
        }),
    }),
  ] as const;
}
