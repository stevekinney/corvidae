/**
 * Which paired Workers are connected now, and when each was last (COR-3273).
 *
 * A socket counts for an installation only once its pairing key proved it at this host's listener
 * and Weft accepted its registration. Weft's registry alone never says so: it holds an identifier
 * through a reconnect, and for whoever sent it. The relay opens Weft's side with a random key of
 * its own, one per installation and never stored, so Weft never sees the pairing key.
 *
 * What a Worker last announced, and when, outlives a restart in one stored row, written when a
 * session registers and when it ends.
 *
 * @module worker-presence
 */

import {
  principalFromApiKey,
  type AuthenticatedPrincipal,
  type Principal,
} from '@lostgradient/backchannel';
import { timingSafeEqualText } from '@lostgradient/cryptography';
import { storageConditionalBatch, type Storage } from '@lostgradient/storage';
import type { TaskQueueAuthorizer, WeftServer, WorkerAdmissionPolicy } from '@lostgradient/weft';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

import {
  installationOfDeployment,
  installationOfQueue,
  personalDeployment,
  personalQueue,
} from '~/src/lib/personal-queue.ts';
import type { WorkerStreamWatch } from './engine-proxy.ts';

/** The most of one announcement this host takes, as the UTF-8 bytes of its JSON. */
const ANNOUNCEMENT_BYTES = 16_384;
/** What changes how the words around it read: controls, marks of text direction, line separators. */
const UNPRINTED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
/** The most of a Worker's own words this host keeps. */
const text = z
  .string()
  .min(1)
  .max(256)
  .refine((words) => !UNPRINTED.test(words));
const connectionShape = {
  id: text,
  provider: text,
  billing: z.enum(['api-key', 'plan', 'platform', 'none']),
  models: z.array(text).max(64),
};
const announcedConnection = z.strictObject({
  scope: text,
  revision: z.int().min(0),
  ...connectionShape,
});
/** What a Worker says it may call, under `interborough` in its Weft manifest's `capabilities`. */
const announcement = z
  .strictObject({
    version: z.literal(1),
    connections: z.array(announcedConnection).max(16),
  })
  .refine((whole) => Buffer.byteLength(JSON.stringify(whole)) <= ANNOUNCEMENT_BYTES);
const presenceRow = z.strictObject({
  version: z.literal(1),
  lastSeenAt: z.int(),
  connections: z.array(announcedConnection).max(16),
});
type Announced = z.infer<typeof announcedConnection>;
type Seen = { readonly lastSeenAt: number; readonly connections: readonly Announced[] };

/** `presence` as `interborough.workers.list` answers it. */
export const workerPresenceSchema = z.strictObject({
  state: z.enum(['connected', 'draining', 'offline']),
  /** When the last session began, or ended if it has. Absent for a Worker never seen. */
  lastSeenAt: z.int().optional(),
  connections: z.array(z.strictObject(connectionShape)),
});
/** See {@link workerPresenceSchema}. */
export type WorkerPresenceView = z.infer<typeof workerPresenceSchema>;

/** One socket a Worker asked for: made before its key is checked, so a withdrawal ends it too. */
export type WorkerAttempt = {
  /**
   * Called once the key proved the installation of `scopeId`. It answers the random key Weft's side
   * opens with, or `undefined` when the installation's access changed since the attempt was made.
   */
  readonly admit: (scopeId: string) => string | undefined;
  /** What the relay reports, and how the host closes the socket. */
  readonly watch: WorkerStreamWatch;
};

type Session = { ended: boolean; registered: boolean; close: () => void };

type WorkerPresenceOptions = {
  readonly storage: Storage;
  readonly now: () => number;
  /** Every stored row this module writes starts with this. */
  readonly rowPrefix: string;
  /** Weft's registry, which exists only once its server does. */
  readonly registry: () => WeftServer['registry'] | undefined;
};

/** Whether `principal` is the one Worker whose own queue this is. */
const owns = (principal: Principal, queue: string): boolean =>
  principal.method === 'api-key' && principal.subject === queue;

/** Whether `principal` is any paired Worker. */
const isPairedWorker = (principal: Principal): boolean =>
  'subject' in principal && installationOfQueue(principal.subject ?? '') !== undefined;

/** The live sessions of paired Workers, and the rows that remember them. */
export function createWorkerPresence(options: WorkerPresenceOptions) {
  const { storage, now, rowPrefix } = options;
  /** Every installation with a pairing row, in lower case. Nobody else registers one's identifier. */
  const known = new Set<string>();
  const sessions = new Map<string, Set<Session>>();
  const keys = new Map<string, string>();
  /** The open sockets of ordinary Weft Workers, by the identifier each registered. */
  const ordinary = new Map<string, Set<() => void>>();
  const lastSeen = new Map<string, Seen>();
  let writes = Promise.resolve();
  let closed = false;

  async function write(installationId: string, seen: Seen): Promise<void> {
    try {
      const value = new TextEncoder().encode(JSON.stringify({ version: 1, ...seen }));
      const key = `${rowPrefix}${installationId}`;
      await storageConditionalBatch(storage, [], [{ type: 'put', key, value }]);
    } catch {
      console.warn(`Worker presence could not record when ${installationId} was last seen.`);
    }
  }

  function remember(installationId: string, seen: Seen): void {
    lastSeen.set(installationId, seen);
    writes = writes.then(() => write(installationId, seen));
  }

  /** What the Worker announced as it registered, or nothing when any part of it is not as agreed. */
  function announcedBy(installationId: string, scopeId: string): readonly Announced[] {
    const capabilities = options.registry()?.getWorker(installationId)?.manifest.capabilities;
    const parsed = announcement.safeParse(capabilities?.['interborough']);
    if (!parsed.success || parsed.data.connections.some(({ scope }) => scope !== scopeId))
      return [];
    return parsed.data.connections;
  }

  /** The session is over: its key opens nothing more, and the end is when it was last seen. */
  function end(installationId: string, session: Session): void {
    if (session.ended) return;
    session.ended = true;
    const open = sessions.get(installationId);
    open?.delete(session);
    if (open?.size === 0) {
      sessions.delete(installationId);
      keys.delete(installationId);
    }
    if (!session.registered) return;
    remember(installationId, {
      lastSeenAt: now(),
      connections: lastSeen.get(installationId)?.connections ?? [],
    });
  }

  /** Closes every socket and attempt of an installation, before this returns. */
  function disconnect(installationId: string): void {
    for (const session of sessions.get(installationId) ?? []) {
      end(installationId, session);
      session.close();
    }
  }

  /** Keeps the installation's identifier for it, and drops an ordinary Worker that took it first. */
  function reserve(installationId: string): void {
    const identifier = installationId.toLowerCase();
    known.add(identifier);
    for (const close of ordinary.get(identifier) ?? []) close();
  }

  function attempt(installationId: string): WorkerAttempt {
    const session: Session = { ended: closed, registered: false, close: () => {} };
    let scope = '';
    if (!closed) {
      const open = sessions.get(installationId) ?? new Set();
      sessions.set(installationId, open.add(session));
    }
    return {
      admit(scopeId) {
        if (session.ended) return undefined;
        scope = scopeId;
        reserve(installationId);
        const key = keys.get(installationId) ?? randomBytes(32).toString('hex');
        keys.set(installationId, key);
        return key;
      },
      watch: {
        opened(close) {
          session.close = close;
          if (session.ended) close();
        },
        registered() {
          if (session.ended || session.registered) return;
          session.registered = true;
          remember(installationId, {
            lastSeenAt: now(),
            connections: announcedBy(installationId, scope),
          });
        },
        closed: () => end(installationId, session),
      },
    };
  }

  /** Watches an ordinary Worker's socket, which closes if its identifier is a paired Worker's. */
  function ordinaryWatch(): WorkerStreamWatch {
    let close = (): void => {};
    let identifier: string | undefined;
    return {
      opened: (closeSocket) => {
        close = closeSocket;
      },
      registered(workerId) {
        identifier = workerId.toLowerCase();
        ordinary.set(identifier, (ordinary.get(identifier) ?? new Set()).add(close));
        if (known.has(identifier)) close();
      },
      closed() {
        if (identifier === undefined) return;
        const open = ordinary.get(identifier);
        open?.delete(close);
        if (open?.size === 0) ordinary.delete(identifier);
      },
    };
  }

  /** The Worker a relay key stands for, which may use its own queue and nothing else. */
  function principalOf(presented: string): AuthenticatedPrincipal | null {
    for (const [installationId, key] of keys) {
      if (timingSafeEqualText(presented, key))
        return principalFromApiKey({
          subject: personalQueue(installationId),
          scopes: ['workers:write'],
        });
    }
    return null;
  }

  /** A paired Worker's queue is its own, over WebSocket alone, and it has no other. */
  const authorizeTaskQueue: TaskQueueAuthorizer = ({ principal, queue, transport }) =>
    installationOfQueue(queue) === undefined
      ? !isPairedWorker(principal)
      : transport === 'websocket' && owns(principal, queue);

  /**
   * On its own queue a paired Worker is itself, in its own deployment, with a build an operator can
   * read. Everyone else has neither its identifier nor any deployment name of that form.
   */
  const workerAdmissionPolicy: WorkerAdmissionPolicy = ({
    principal,
    queue,
    workerId,
    manifest,
    transport,
  }) => {
    const installationId = installationOfQueue(queue);
    const { name: deployment, buildId, artifactDigest } = manifest.deployment;
    const admitted =
      installationId === undefined
        ? !known.has(workerId.toLowerCase()) &&
          installationOfDeployment(deployment) === undefined &&
          (principal === undefined || !isPairedWorker(principal))
        : transport === 'websocket' &&
          principal !== undefined &&
          owns(principal, queue) &&
          workerId === installationId &&
          deployment === personalDeployment(installationId) &&
          [buildId, artifactDigest].every((words) => text.safeParse(words).success);
    return admitted
      ? { status: 'accepted' }
      : { status: 'rejected', reason: 'This Worker cannot register here.' };
  };

  async function storedPresence(): Promise<Map<string, Seen>> {
    const stored = new Map<string, Seen>();
    for await (const [key, bytes] of storage.scan(rowPrefix)) {
      const installationId = key.slice(rowPrefix.length);
      try {
        stored.set(installationId, presenceRow.parse(JSON.parse(new TextDecoder().decode(bytes))));
      } catch {
        console.warn(`Worker presence skipped a damaged row for ${installationId}.`);
      }
    }
    return stored;
  }

  /** The presence of any installation, as storage and the open sockets have it now. */
  async function read(): Promise<(installationId: string) => WorkerPresenceView> {
    const stored = await storedPresence();
    const health = new Map(
      options
        .registry()
        ?.getWorkerSummaries(now())
        .map((worker) => [worker.id, worker.health]),
    );
    return (installationId) => {
      const held = lastSeen.get(installationId);
      const kept = stored.get(installationId);
      // Another host over the same storage may have seen the Worker later than this one did.
      const seen = held !== undefined && held.lastSeenAt >= (kept?.lastSeenAt ?? 0) ? held : kept;
      const registered = [...(sessions.get(installationId) ?? [])].some(
        (session) => session.registered,
      );
      const working = (health.get(installationId) ?? 'active') === 'active';
      return {
        state: !registered ? 'offline' : working ? 'connected' : 'draining',
        ...(seen === undefined ? {} : { lastSeenAt: seen.lastSeenAt }),
        connections: ((registered ? held : seen)?.connections ?? []).map(
          ({ id, provider, billing, models }) => ({ id, provider, billing, models }),
        ),
      };
    };
  }

  return {
    reserve,
    disconnect,
    attempt,
    ordinaryWatch,
    principalOf,
    authorizeTaskQueue,
    workerAdmissionPolicy,
    read,
    /** Ends every session as the host stops, and waits for what that recorded. */
    async close(): Promise<void> {
      closed = true;
      for (const installationId of sessions.keys()) disconnect(installationId);
      await writes;
    },
  };
}

/** See {@link createWorkerPresence}. */
export type WorkerPresence = ReturnType<typeof createWorkerPresence>;
