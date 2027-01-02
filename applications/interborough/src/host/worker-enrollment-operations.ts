/**
 * Worker enrollment on the host's operation catalog (COR-3247), served with the Bureau's operations
 * at `/bureau/jsonrpc` and `/jsonrpc`. Only a current administrator reaches them: a member, a machine
 * caller and a principal with no workspace are refused before anything is read.
 *
 * - `interborough.workers.list` answers every enrollment from the stored records, and whether an
 *   `active` one is connected from the sockets its key opened (`worker-presence.ts`).
 * - `.pairing.create` answers a one-use code with the `scopeId` and this host's own loopback origin,
 *   which a Worker on this machine pairs with. Hosted mode offers no pairing.
 * - `.pairing.get` answers whether a code is unused, used (and by which installation) or expired.
 * - `.pairing.cancel` removes an unused code. `.revoke` revokes an enrollment, whoever made it.
 *
 * The caller is confirmed again immediately before each write, and a read is withheld when their
 * membership changed while it was answered.
 *
 * @module worker-enrollment-operations
 */

import { defineOperation, type Principal } from '@lostgradient/backchannel';
import {
  authorizeWorkspaceClass,
  type BureauInternals,
  type WorkspaceMembership,
  type WorkspaceMembershipOptions,
} from '@lostgradient/bureau';
import type { Storage } from '@lostgradient/storage';
import type { WeftServer } from '@lostgradient/weft';
import { z } from 'zod';

import { createWorkerAccess } from './worker-access.ts';
import { workerConnection, workerEnrollmentRoutes } from './worker-enrollment-routes.ts';
import {
  createWorkerEnrollment,
  EnrollmentConflictError,
  EnrollmentNotFoundError,
  WORKER_ENROLLMENT_PREFIX,
  type EnrollmentMember,
  type Standing,
  type WorkerEnrollment,
} from './worker-enrollment.ts';
import { createWorkerPresence, workerPresenceSchema } from './worker-presence.ts';

/** What {@link workerEnrollmentOperations} reads, asked on each call: the home is open by then. */
export type WorkerEnrollmentOperationsHost = {
  /** The stored rows and their transitions. */
  readonly enrollment: WorkerEnrollment;
  /** The member `actor` is now, or `undefined` when their membership changed or ended. */
  readonly current: (actor: WorkspaceMembership) => Promise<WorkspaceMembership | undefined>;
  /** `http://127.0.0.1:<bound port>`, or `undefined` in hosted mode, which offers no pairing. */
  readonly pairingOrigin: () => string | undefined;
};

const forbidden = () => ({ code: 'Forbidden' as const, message: 'Not allowed', data: {} });
const conflict = (reason: string) => ({
  code: 'Conflict' as const,
  message: 'The Worker enrollment could not be changed.',
  data: { reason },
});

/** The fault a refusal is answered with. Nothing of a failure's own text is repeated. */
function faultOf(error: unknown): unknown {
  // A fault this module raised itself is already the answer.
  if (typeof error === 'object' && error !== null && !(error instanceof Error) && 'code' in error)
    return error;
  if (error instanceof EnrollmentNotFoundError)
    return { code: 'NotFound' as const, message: 'Nothing by that identifier', data: {} };
  if (error instanceof EnrollmentConflictError) return conflict(error.reason);
  return {
    code: 'Unavailable' as const,
    message: 'Worker enrollment is unavailable.',
    data: {},
  };
}

function mayAdminister(member: WorkspaceMembership): boolean {
  return (
    member.actorKind !== 'service' &&
    member.capabilities.includes('workspace:use') &&
    member.capabilities.includes('workspace:manage')
  );
}

/** The verified administrator behind `principal`. */
function administratorOf(principal: Principal): WorkspaceMembership {
  const member = principal.method === 'unauthenticated' ? undefined : principal.workspace;
  if (member === undefined || !mayAdminister(member)) throw forbidden();
  return member;
}

const behavior = { read: { kind: 'read' as const }, command: { kind: 'command' as const } };
const served = {
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  access: { kind: 'authenticated' },
  mcpExposable: false,
  discoverable: true,
  transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
  authorize: async ({ principal }: { readonly principal: Principal }) =>
    authorizeWorkspaceClass('administrator-shared', principal),
  producibleFaults: ['InvalidParams', 'Forbidden', 'NotFound', 'Conflict', 'Unavailable'],
} as const;

const worker = z.strictObject({
  installationId: z.string(),
  label: z.string(),
  state: z.enum(['confirmed', 'active', 'expired', 'revoked']),
  generation: z.number(),
  origin: z.string(),
  responsibleActorId: z.string(),
  /** Whether an `active` Worker is connected, and what it last said it may call. */
  presence: workerPresenceSchema.optional(),
});

/**
 * The enrollment operations over `host`.
 *
 * @internal Exported so a test asks them as a principal no real host would route to them.
 */
export function workerEnrollmentOperations(host: () => WorkerEnrollmentOperationsHost) {
  const answering = async <Value>(work: () => Promise<Value>): Promise<Value> => {
    try {
      return await work();
    } catch (error) {
      throw faultOf(error);
    }
  };

  /** Refuses a caller who is no longer the administrator who asked. */
  const confirmation = (actor: WorkspaceMembership) => async () => {
    const now = await host().current(actor);
    if (now === undefined || !mayAdminister(now)) throw forbidden();
  };

  return [
    defineOperation({
      ...served,
      name: 'interborough.workers.list',
      summary: 'List the enrolled Workers.',
      behavior: behavior.read,
      destructive: false,
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ workers: z.array(worker) }),
      invoke: async ({ principal }) => {
        const actor = administratorOf(principal);
        return answering(async () => {
          const workers = await host().enrollment.list();
          await confirmation(actor)();
          return { workers };
        });
      },
    }),
    defineOperation({
      ...served,
      name: 'interborough.workers.pairing.create',
      summary: 'Create a one-use code a Worker pairs with.',
      behavior: behavior.command,
      destructive: false,
      inputSchema: z.strictObject({ label: z.string().min(1).max(128).regex(/\S/) }),
      outputSchema: z.strictObject({
        code: z.string(),
        codeId: z.string(),
        expiresAt: z.number(),
        scopeId: z.string(),
        origin: z.string(),
      }),
      invoke: async ({ input, principal }) => {
        const actor = administratorOf(principal);
        return answering(async () => {
          const bound = host().pairingOrigin();
          if (bound === undefined) throw conflict('pairing-unavailable');
          // Normalized, so port 80 is left out as the pairing contract requires.
          const { origin } = new URL(bound);
          const issued = await host().enrollment.createCode(
            { owner: actor.owner, actorId: actor.actorId },
            input.label,
            confirmation(actor),
          );
          return { ...issued, origin };
        });
      },
    }),
    defineOperation({
      ...served,
      name: 'interborough.workers.pairing.get',
      summary: 'Read whether a Worker pairing code was used, and by which installation.',
      behavior: behavior.read,
      destructive: false,
      inputSchema: z.strictObject({ codeId: z.uuid() }),
      outputSchema: z.discriminatedUnion('state', [
        z.strictObject({ state: z.literal('unused') }),
        z.strictObject({ state: z.literal('used'), installationId: z.string().optional() }),
        z.strictObject({ state: z.literal('expired') }),
      ]),
      invoke: async ({ input, principal }) => {
        const actor = administratorOf(principal);
        return answering(async () => {
          const standing = await host().enrollment.codeStanding(input.codeId);
          await confirmation(actor)();
          return standing;
        });
      },
    }),
    defineOperation({
      ...served,
      name: 'interborough.workers.pairing.cancel',
      summary: 'Cancel an unused Worker pairing code.',
      behavior: behavior.command,
      destructive: true,
      inputSchema: z.strictObject({ codeId: z.uuid() }),
      outputSchema: z.strictObject({ cancelled: z.literal(true) }),
      invoke: async ({ input, principal }) => {
        const actor = administratorOf(principal);
        return answering(async () => {
          await host().enrollment.cancelCode(actor, input.codeId, confirmation(actor));
          return { cancelled: true as const };
        });
      },
    }),
    defineOperation({
      ...served,
      name: 'interborough.workers.revoke',
      summary: 'Revoke an enrolled Worker.',
      behavior: behavior.command,
      destructive: true,
      inputSchema: z.strictObject({ installationId: z.uuid() }),
      outputSchema: z.strictObject({ revoked: z.literal(true) }),
      invoke: async ({ input, principal }) => {
        const actor = administratorOf(principal);
        return answering(async () => {
          await host().enrollment.revoke(
            { owner: actor.owner, actorId: actor.actorId },
            input.installationId,
            confirmation(actor),
          );
          return { revoked: true as const };
        });
      },
    }),
  ];
}

type HostWorkerEnrollmentOptions = {
  readonly storage: Storage;
  readonly now: () => number;
  /** The member directory: a one-person home's is its local owner alone. */
  readonly directory: WorkspaceMembershipOptions;
  /** The Bureau's audit trail, or `undefined` while there is none to write to. */
  readonly auditTrail: () =>
    | {
        record(entry: {
          runId: string;
          type: string;
          principal: string;
          detail: unknown;
          strict: true;
        }): Promise<void>;
      }
    | undefined;
  readonly pairingOrigin: () => string | undefined;
  /** Weft's Worker registry, or `undefined` before its server exists. */
  readonly registry: () => WeftServer['registry'] | undefined;
  /** The Bureau's process ID and which others run, or `undefined` while there is no Bureau. */
  readonly processLease: () => BureauInternals['processLease'] | undefined;
  /** Told that a Worker's session or access changed at this host. */
  readonly onChange?: () => void;
};

/**
 * Enrollment as one host serves it: its machine routes, its catalog operations, and the sockets its
 * Workers connect with.
 */
export function createHostWorkerEnrollment(options: HostWorkerEnrollmentOptions) {
  const { directory } = options;
  const presence = createWorkerPresence({
    storage: options.storage,
    now: options.now,
    rowPrefix: `${WORKER_ENROLLMENT_PREFIX}presence:`,
    registry: options.registry,
    processLease: options.processLease,
    ...(options.onChange === undefined ? {} : { onChange: options.onChange }),
  });

  const membership = async (owner: string): Promise<WorkspaceMembership | null> => {
    if (directory.resolveOwnerMembership === undefined)
      throw new Error('The member directory cannot look an owner up.');
    const found = await directory.resolveOwnerMembership(owner);
    return found?.workspaceId === directory.workspaceId ? found : null;
  };

  const standing = async ({ owner, actorId }: EnrollmentMember): Promise<Standing> => {
    let found: WorkspaceMembership | null;
    try {
      found = await membership(owner);
    } catch {
      return 'unknown';
    }
    return found !== null && found.actorId === actorId && mayAdminister(found)
      ? 'administrator'
      : 'not-administrator';
  };

  const enrollment = createWorkerEnrollment({
    storage: options.storage,
    now: options.now,
    standing,
    presence,
    onClaimed: options.onChange,
    // Strict, so a record the trail would drop (a shutdown) is refused and said rather than lost.
    audit: async ({ type, actor, subject, installationId, generation, reason }) => {
      const trail = options.auditTrail();
      if (trail === undefined) throw new Error('No audit trail is open.');
      await trail.record({
        runId: subject,
        type,
        principal: actor,
        detail: {
          ...(installationId === undefined ? {} : { installationId }),
          ...(generation === undefined ? {} : { generation }),
          reason,
        },
        strict: true,
      });
    },
  });

  const host: WorkerEnrollmentOperationsHost = {
    enrollment,
    current: async (actor) => {
      const found = await membership(actor.owner);
      return found?.actorId === actor.actorId &&
        found.membershipRevision === actor.membershipRevision
        ? found
        : undefined;
    },
    pairingOrigin: options.pairingOrigin,
  };

  return {
    routes: workerEnrollmentRoutes(enrollment),
    operations: workerEnrollmentOperations(() => host),
    presence,
    access: createWorkerAccess(options.storage),
    connect: workerConnection(enrollment, presence),
    pairingOf: enrollment.pairingOf,
    pairedBy: enrollment.pairedBy,
    active: enrollment.active,
  };
}
