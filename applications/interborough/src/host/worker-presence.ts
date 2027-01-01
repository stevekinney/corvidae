/**
 * Which paired Workers are connected now, and when each was last (COR-3273).
 *
 * A socket counts for an installation only once its pairing key proved it at this host's listener
 * and Weft accepted its registration. Weft's registry alone never says so: it holds an identifier
 * through a reconnect, and for whoever sent it. The relay opens Weft's side with a random key of
 * its own, one per socket and never stored, so Weft never sees the pairing key.
 *
 * What a Worker last announced, and when, outlives a restart in one stored row, written when a
 * session registers and when it ends. Several hosts may share one storage, so the row also names the
 * process that holds the session (COR-3679). Another host believes it while that process keeps its
 * lease, so a host that stops or dies takes its Workers' presence with it, and nothing has to renew
 * one.
 *
 * @module worker-presence
 */

import type { AuthenticatedPrincipal } from '@lostgradient/backchannel';
import type { BureauInternals } from '@lostgradient/bureau';
import { timingSafeEqualText } from '@lostgradient/cryptography';
import { storageConditionalBatch, type Storage } from '@lostgradient/storage';
import type { WeftServer } from '@lostgradient/weft';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

import type { WorkerStreamWatch } from './engine-proxy.ts';
import { principalOfAdmission, workerText, type WorkerAdmission } from './worker-access.ts';

/** The most of one announcement this host takes, as the UTF-8 bytes of its JSON. */
const ANNOUNCEMENT_BYTES = 16_384;
const connectionShape = {
  id: workerText,
  provider: workerText,
  billing: z.enum(['api-key', 'plan', 'platform', 'none']),
  models: z.array(workerText).max(64),
};
const announcedConnection = z.strictObject({
  scope: workerText,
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
const seenShape = {
  lastSeenAt: z.int(),
  connections: z.array(announcedConnection).max(16),
};
/** Version 1 never said whether the session had ended, nor where it was. */
const presenceRow = z.discriminatedUnion('version', [
  z.strictObject({ version: z.literal(1), ...seenShape }),
  z.strictObject({
    version: z.literal(2),
    ...seenShape,
    /** The Bureau process that holds the session. None once it ended. */
    holder: z.string().min(1).max(256).optional(),
  }),
]);
type PresenceRow = z.infer<typeof presenceRow>;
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

/** Whether a Worker is there now, and which session of it was the latest. */
export type WorkerStandingNow = {
  /** `connected` also while it is at another host, whose row can't say that it is draining. */
  readonly state: WorkerPresenceView['state'];
  /**
   * Another value once the Worker was there in between: another session began, or a drain was taken
   * back. It says nothing else.
   */
  readonly absence: string;
};

/** One socket a Worker asked for: made before its key is checked, so a withdrawal ends it too. */
export type WorkerAttempt = {
  /**
   * Called once the key proved this pairing. It answers the random key Weft's side opens with, or
   * `undefined` when the installation's access changed since the attempt was made.
   */
  readonly admit: (admission: WorkerAdmission & { readonly scopeId: string }) => string | undefined;
  /** What the relay reports, and how the host closes the socket. */
  readonly watch: WorkerStreamWatch;
};

type Session = {
  ended: boolean;
  registered: boolean;
  close: () => void;
  /** Once its key proved a pairing. */
  admitted?: { readonly relayKey: string; readonly pairing: WorkerAdmission };
};

type WorkerPresenceOptions = {
  readonly storage: Storage;
  readonly now: () => number;
  /** Every stored row this module writes starts with this. */
  readonly rowPrefix: string;
  /** Weft's registry, which exists only once its server does. */
  readonly registry: () => WeftServer['registry'] | undefined;
  /** This process's own ID, and whether another one runs. `undefined` before there is a Bureau. */
  readonly processLease: () =>
    Pick<BureauInternals['processLease'], 'processId' | 'isLive'> | undefined;
  /** Told that a session began or ended here, or that a Worker's access changed here (COR-3669). */
  readonly onChange?: () => void;
};

/** How often one change of a row is tried over a row that keeps changing. */
const WRITE_ATTEMPTS = 3;

function parsedRow(bytes: Uint8Array): PresenceRow | undefined {
  try {
    return presenceRow.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return undefined;
  }
}

const holderOf = (row: PresenceRow | undefined): string | undefined =>
  row?.version === 2 ? row.holder : undefined;

/** The live sessions of paired Workers, and the rows that remember them. */
export function createWorkerPresence(options: WorkerPresenceOptions) {
  const { storage, now, rowPrefix } = options;
  const sessions = new Map<string, Set<Session>>();
  /** The open sockets of ordinary Weft Workers, by the identifier each registered. */
  const ordinary = new Map<string, Set<() => void>>();
  const lastSeen = new Map<string, Seen>();
  /** How many sessions of each installation began here. */
  const begun = new Map<string, number>();
  /** When the drain began under which the last session of each installation ended here, if any. */
  const endedUnder = new Map<string, number | undefined>();
  /** The last write of each installation's row, which the next one follows. */
  const writes = new Map<string, Promise<void>>();
  let closed = false;

  const sessionsOf = (installationId: string): Session[] => [
    ...(sessions.get(installationId) ?? []),
  ];
  const isRegistered = (session: Session): boolean => session.registered;

  /**
   * Writes what `next` makes of the stored row, if that row is still the stored one. Another host may
   * write it at the same time, and then `next` judges what that one left, with `lost` set.
   */
  async function change(
    installationId: string,
    next: (stored: PresenceRow | undefined, lost: boolean) => PresenceRow | undefined,
  ): Promise<void> {
    const key = `${rowPrefix}${installationId}`;
    for (let tried = 0; tried < WRITE_ATTEMPTS; tried += 1) {
      const bytes = await storage.get(key);
      const row = next(bytes === null ? undefined : parsedRow(bytes), tried > 0);
      if (row === undefined) return;
      const value = new TextEncoder().encode(JSON.stringify(row));
      if (
        await storageConditionalBatch(
          storage,
          [{ key, expectedValue: bytes }],
          [{ type: 'put', key, value }],
        )
      )
        return;
    }
    throw new Error('The row kept changing.');
  }

  function record(installationId: string, next: Parameters<typeof change>[1]): void {
    const previous = writes.get(installationId) ?? Promise.resolve();
    const write = previous
      .then(() => change(installationId, next))
      .catch(() => {
        console.warn(`Worker presence could not record when ${installationId} was last seen.`);
      })
      .finally(() => {
        if (writes.get(installationId) === write) writes.delete(installationId);
      });
    writes.set(installationId, write);
  }

  const ownProcess = (): string | undefined => options.processLease()?.processId;

  /** A session began here. It replaces whatever the row says, unless another host's began meanwhile. */
  function recordBeginning(installationId: string, seen: Seen): void {
    const holder = ownProcess();
    lastSeen.set(installationId, seen);
    record(installationId, (stored, lost) => {
      const other = holderOf(stored);
      if (lost && other !== undefined && other !== holder) return undefined;
      return {
        version: 2,
        lastSeenAt: seen.lastSeenAt,
        connections: [...seen.connections],
        ...(holder === undefined ? {} : { holder }),
      };
    });
  }

  /** A session ended here. The Worker may be at another host by now, whose row this leaves alone. */
  function recordEnd(installationId: string, seen: Seen): void {
    const holder = ownProcess();
    lastSeen.set(installationId, seen);
    record(installationId, (stored) =>
      stored?.version === 2 && stored.holder === holder
        ? { version: 2, lastSeenAt: seen.lastSeenAt, connections: [...seen.connections] }
        : undefined,
    );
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
    if (open?.size === 0) sessions.delete(installationId);
    // A reconnect can register before the socket it replaces closes, and is what counts then.
    if (!session.registered || sessionsOf(installationId).some(isRegistered)) return;
    endedUnder.set(installationId, options.registry()?.workerDrainStartedAt(installationId));
    recordEnd(installationId, {
      lastSeenAt: now(),
      connections: lastSeen.get(installationId)?.connections ?? [],
    });
    options.onChange?.();
  }

  function drop(installationId: string, session: Session): void {
    end(installationId, session);
    session.close();
  }

  /** Closes every socket and attempt of an installation, before this returns. */
  function disconnect(installationId: string): void {
    for (const session of sessionsOf(installationId)) drop(installationId, session);
    // Its pairing has changed, also when nothing was open.
    options.onChange?.();
  }

  /**
   * Lets a session in by its pairing, unless a later one is here already. Another host may have
   * changed the key, so a session of an earlier pairing can still be open, and ends now.
   */
  function admitted(session: Session, pairing: WorkerAdmission): string | undefined {
    const { installationId, generation } = pairing;
    const others = sessionsOf(installationId).flatMap((other) =>
      other === session || other.admitted === undefined
        ? []
        : [{ other, held: other.admitted.pairing.generation }],
    );
    if (others.some(({ held }) => held > generation)) return undefined;
    for (const { other, held } of others) if (held < generation) drop(installationId, other);
    // A program that took the identifier before it was paired gives it up now.
    for (const close of ordinary.get(installationId) ?? []) close();
    const relayKey = randomBytes(32).toString('hex');
    session.admitted = { relayKey, pairing };
    return relayKey;
  }

  function attempt(installationId: string): WorkerAttempt {
    const session: Session = { ended: closed, registered: false, close: () => {} };
    let scope = '';
    if (!closed) {
      const open = sessions.get(installationId) ?? new Set();
      sessions.set(installationId, open.add(session));
    }
    return {
      admit({ scopeId, ...pairing }) {
        if (session.ended) return undefined;
        scope = scopeId;
        return admitted(session, pairing);
      },
      watch: {
        opened(close) {
          session.close = close;
          if (session.ended) close();
        },
        registered() {
          if (session.ended || session.registered) return;
          session.registered = true;
          begun.set(installationId, (begun.get(installationId) ?? 0) + 1);
          recordBeginning(installationId, {
            lastSeenAt: now(),
            connections: announcedBy(installationId, scope),
          });
          options.onChange?.();
        },
        closed: () => end(installationId, session),
      },
    };
  }

  /** Watches an ordinary Worker's socket, which closes if its identifier's paired Worker is here. */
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
        if (sessionsOf(identifier).some((session) => session.admitted !== undefined)) close();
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
    for (const open of sessions.values()) {
      for (const { admitted: held } of open) {
        if (held !== undefined && timingSafeEqualText(presented, held.relayKey))
          return principalOfAdmission(held.pairing);
      }
    }
    return null;
  }

  /** What a caller that reads often asks for: a damaged row is skipped without a word. */
  type Reading = { readonly report?: boolean };

  async function storedPresence({ report = true }: Reading): Promise<Map<string, PresenceRow>> {
    const stored = new Map<string, PresenceRow>();
    for await (const [key, bytes] of storage.scan(rowPrefix)) {
      const installationId = key.slice(rowPrefix.length);
      const row = parsedRow(bytes);
      if (row !== undefined) stored.set(installationId, row);
      else if (report) console.warn(`Worker presence skipped a damaged row for ${installationId}.`);
    }
    return stored;
  }

  /** Which other processes that hold a session are running. One whose lease can't be read is not. */
  async function runningHolders(rows: Iterable<PresenceRow>): Promise<ReadonlySet<string>> {
    const lease = options.processLease();
    const holders = new Set([...rows].flatMap((row) => holderOf(row) ?? []));
    if (lease?.processId !== undefined) holders.delete(lease.processId);
    const running = await Promise.all(
      [...holders].map(async (holder) => {
        try {
          return (await lease?.isLive(holder)) === true ? [holder] : [];
        } catch {
          return [];
        }
      }),
    );
    return new Set(running.flat());
  }

  /** The state of any installation and what it last announced, by storage and the open sockets. */
  async function readSeen(reading: Reading = {}) {
    const stored = await storedPresence(reading);
    const running = await runningHolders(stored.values());
    const health = new Map(
      options
        .registry()
        ?.getWorkerSummaries(now())
        .map((worker) => [worker.id, worker.health]),
    );
    const stateHere = (installationId: string): WorkerPresenceView['state'] =>
      (health.get(installationId) ?? 'active') === 'active' ? 'connected' : 'draining';
    /** What is known of a Worker with no session here. */
    const elsewhere = (installationId: string) => {
      const held = lastSeen.get(installationId);
      const kept = stored.get(installationId);
      if (kept !== undefined && running.has(holderOf(kept) ?? ''))
        return { state: 'connected' as const, seen: kept };
      // Another host over the same storage may have seen the Worker later than this one did.
      const later = held !== undefined && held.lastSeenAt >= (kept?.lastSeenAt ?? 0);
      return { state: 'offline' as const, seen: later ? held : kept };
    };
    return (
      installationId: string,
    ): { state: WorkerPresenceView['state']; seen: Seen | undefined } =>
      sessionsOf(installationId).some(isRegistered)
        ? { state: stateHere(installationId), seen: lastSeen.get(installationId) }
        : elsewhere(installationId);
  }

  /** The presence of any installation, as `interborough.workers.list` answers it. */
  async function read(
    reading: Reading = {},
  ): Promise<(installationId: string) => WorkerPresenceView> {
    const seenOf = await readSeen(reading);
    return (installationId) => {
      const { state, seen } = seenOf(installationId);
      return {
        state,
        ...(seen === undefined ? {} : { lastSeenAt: seen.lastSeenAt }),
        connections: (seen?.connections ?? []).map(({ id, provider, billing, models }) => ({
          id,
          provider,
          billing,
          models,
        })),
      };
    };
  }

  /**
   * What a Worker offers while it is connected at any host and takes work, or `undefined` while it
   * doesn't. Another host's row can't say that its Worker is draining.
   */
  async function offersOf(installationId: string): Promise<readonly Announced[] | undefined> {
    const seenOf = await readSeen();
    const { state, seen } = seenOf(installationId);
    return state === 'connected' ? (seen?.connections ?? []) : undefined;
  }

  /**
   * Whether the Worker is there, and which absence this is if it isn't (COR-3671). Somebody who
   * counts how long it has been away sees by the second that it came back, however briefly: a
   * session that began, or a drain that began later than the one it was away under.
   */
  async function standingOf(installationId: string): Promise<WorkerStandingNow> {
    const seenOf = await readSeen({ report: false });
    const { state, seen } = seenOf(installationId);
    // One seen later than this host saw any was at another host.
    const elsewhere = seen === lastSeen.get(installationId) ? '' : (seen?.lastSeenAt ?? '');
    // A Worker that leaves during a drain is still away for the same reason, and since then.
    const drained =
      state === 'draining'
        ? options.registry()?.workerDrainStartedAt(installationId)
        : endedUnder.get(installationId);
    return { state, absence: [begun.get(installationId) ?? 0, elsewhere, drained ?? ''].join('/') };
  }

  return {
    disconnect,
    attempt,
    ordinaryWatch,
    principalOf,
    read,
    offersOf,
    standingOf,
    /** Ends every session as the host stops, and waits for what that recorded. */
    async close(): Promise<void> {
      closed = true;
      for (const installationId of sessions.keys()) disconnect(installationId);
      await Promise.all(writes.values());
    },
  };
}

/** See {@link createWorkerPresence}. */
export type WorkerPresence = ReturnType<typeof createWorkerPresence>;
