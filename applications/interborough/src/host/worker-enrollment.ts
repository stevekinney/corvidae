/**
 * Enrolling and revoking a person's own Worker (COR-3247): the stored rows, and every transition on
 * them. The pairing contract of `@lostgradient/backchannel` decides what a record may become.
 *
 * Several hosts may share one storage, so nothing is held in memory and every write is conditional on
 * the bytes it was judged from. A write that loses is judged again from a fresh read.
 *
 * Only digests of a code and of a key secret are stored, and no audit event carries either.
 *
 * @module worker-enrollment
 */

import {
  applyWorkerPairing,
  decideWorkerPairing,
  decideWorkerPosition,
  observeWorkerPairing,
  WorkerPairingStatusSchema,
  type WorkerPairingCommand,
  type WorkerPairingRecord,
} from '@lostgradient/backchannel/worker-contracts';
import { sha256HexSync as digest, timingSafeEqualHex } from '@lostgradient/cryptography';
import {
  storageConditionalBatch,
  type BatchOperation,
  type ConditionalBatchCondition,
  type Storage,
} from '@lostgradient/storage';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';

import type { WorkerAdmission } from './worker-access.ts';
import type { StandingPairing } from './worker-model-step.ts';
import type { WorkerPresence, WorkerPresenceView } from './worker-presence.ts';

/** Every stored enrollment row starts with this. The application manages the prefix. */
export const WORKER_ENROLLMENT_PREFIX = 'interborough:worker-enrollment:';

const CODE_LIFETIME = 5 * 60 * 1000;
/** How long after expiry a code is still answered as expired, not unknown. */
const CODE_MEMORY = 24 * 60 * 60 * 1000;
/** How far ahead an `active` answer's grant reaches. Renewed at every read. */
const GRANT_LIFETIME = 60 * 60 * 1000;

/** A temporary condition: storage, the directory, or a row this host cannot read. */
class EnrollmentUnavailableError extends Error {
  constructor() {
    super('Worker enrollment is unavailable.');
    this.name = 'EnrollmentUnavailableError';
  }
}

/** No code or enrollment has the identifier an operation named. */
export class EnrollmentNotFoundError extends Error {
  constructor() {
    super('Nothing by that identifier.');
    this.name = 'EnrollmentNotFoundError';
  }
}

/** A code that was used or expired, which cancelling cannot take back. */
export class EnrollmentConflictError extends Error {
  constructor(
    /** Which of the two ended it. */
    readonly reason: 'code-used' | 'code-expired',
  ) {
    super('The code can no longer be cancelled.');
    this.name = 'EnrollmentConflictError';
  }
}

/** A member, as the directory names them. */
export type EnrollmentMember = {
  /** The identity the member's records are kept under. */
  readonly owner: string;
  /** The member's actor. */
  readonly actorId: string;
};

/** `unknown`: the directory cannot answer now. */
export type Standing = 'administrator' | 'not-administrator' | 'unknown';

type EnrollmentEvent = {
  readonly type:
    | 'worker.code-created'
    | 'worker.code-cancelled'
    | 'worker.paired'
    | 'worker.rotated'
    | 'worker.revoked'
    | 'worker.refused';
  readonly actor: string;
  readonly subject: string;
  readonly installationId?: string;
  readonly generation?: number;
  readonly reason: 'requested' | 'code' | 'key' | 'administrator' | 'old_copy' | StartRefusal;
};

type StartRefusal =
  | 'code_expired'
  | 'code_used'
  | 'code_unknown'
  | 'attempt_in_progress'
  | 'already_paired'
  | 'refused';

type CommandAnswer = { readonly ok: true } | { readonly ok: false; readonly reason: StartRefusal };

/** A Worker's key, as its headers or a rotation's body carry it. */
export type MachineKey = {
  /** The public handle of the key. */
  readonly keyId: string;
  /** The key itself. Only its digest is stored. */
  readonly secret: string;
};

/** Where a machine call says it is going. */
export type Destination = {
  /** The storage's one scope. */
  readonly scopeId: string;
  /** The Worker's installation. */
  readonly installationId: string;
  /** The origin the Worker pinned. */
  readonly origin: string;
};

type EnrolledWorker = {
  readonly installationId: string;
  readonly label: string;
  readonly state: 'confirmed' | 'active' | 'expired' | 'revoked';
  readonly generation: number;
  readonly origin: string;
  readonly responsibleActorId: string;
  /** Of an `active` Worker alone. */
  readonly presence?: WorkerPresenceView;
};

/** An `active` pairing, as this host alone knows it: a caller is never told `owner`. */
export type ActivePairing = {
  /** The paired installation. */
  readonly installationId: string;
  /** What whoever paired it called it. */
  readonly label: string;
  /** Whose it is, as every record of theirs names them. */
  readonly owner: string;
  /** Whether they are still an administrator, whose Worker alone runs anything. */
  readonly standing: Standing;
  /** Whether it is connected, and what it last announced. */
  readonly presence: WorkerPresenceView;
};

type CodeStanding =
  | { readonly state: 'unused' | 'expired' }
  /** Without an `installationId` when the code was spent before its row recorded one. */
  | { readonly state: 'used'; readonly installationId?: string };

type WorkerEnrollmentOptions = {
  readonly storage: Storage;
  readonly now: () => number;
  /** Whether a member is a current administrator of this workspace. */
  readonly standing: (member: EnrollmentMember) => Promise<Standing>;
  readonly audit: (event: EnrollmentEvent) => Promise<void>;
  /** The open sockets of paired Workers, which a change to a record closes. */
  readonly presence: Pick<WorkerPresence, 'disconnect' | 'read'>;
  /** Told that an installation finished pairing, so its record is `active` (COR-3670). */
  readonly onClaimed?: (() => void) | undefined;
};

const member = z.strictObject({ owner: z.string().min(1), actorId: z.string().min(1) });
const version = z.literal(1);
const scopeRow = z.strictObject({ version, scopeId: z.uuid() });
const principalRow = z.strictObject({ version, principalId: z.uuid() });
const codeRow = z.strictObject({
  version,
  codeId: z.uuid(),
  issuer: member,
  label: z.string(),
  /** How many revocations had been made when the code was, so the two are ordered without a clock. */
  revocations: z.int(),
  expiresAt: z.int(),
  spent: z.boolean(),
  /** Which installation spent it. A row spent before this was recorded has none. */
  installationId: z.uuid().optional(),
});
/** How many revocations this storage has made. Only a revocation writes it. */
const revocationsRow = z.strictObject({ version, count: z.int() });

/** The contract's record. No `pending` one is ever stored. */
const storedRecord = z
  .record(z.string(), z.unknown())
  .transform((value, context): WorkerPairingRecord => {
    const { ownerId, keyId, ...status } = value;
    const handles = z.strictObject({ ownerId: z.uuid(), keyId: z.uuid() });
    const identified = handles.safeParse({ ownerId, keyId });
    const parsed = WorkerPairingStatusSchema.safeParse(status);
    if (identified.success && parsed.success && parsed.data.state !== 'pending') {
      return { ...parsed.data, ...identified.data };
    }
    context.addIssue({ code: 'custom', message: 'Not a stored pairing record' });
    return z.NEVER;
  });

const pairingRow = z.strictObject({
  version,
  record: storedRecord,
  keyDigest: z.string(),
  responsible: member,
  label: z.string(),
  startedAt: z.int(),
  updatedAt: z.int(),
  /** The latest revocation, kept when the installation pairs again. `count` is its place in order. */
  revoked: z.strictObject({ by: member, at: z.int(), count: z.int() }).optional(),
});

/**
 * The last position accepted from an installation's home (COR-3663), beside its pairing row. One of
 * an earlier attempt says nothing about this one.
 */
const positionRow = z.strictObject({
  version,
  attemptId: z.uuid(),
  count: z.int().min(1),
  marker: z.uuid(),
});

type CodeRow = z.infer<typeof codeRow>;
type PairingRow = z.infer<typeof pairingRow>;
type Held<Row> = { readonly key: string; readonly bytes: Uint8Array; readonly row: Row };

const scopeKey = `${WORKER_ENROLLMENT_PREFIX}scope`;
const revocationsKey = `${WORKER_ENROLLMENT_PREFIX}revocations`;
const principalKey = (owner: string): string =>
  `${WORKER_ENROLLMENT_PREFIX}principal:${encodeURIComponent(owner)}`;
const codePrefix = `${WORKER_ENROLLMENT_PREFIX}code:`;
const pairingPrefix = `${WORKER_ENROLLMENT_PREFIX}pairing:`;
/** The key of one installation's pairing row. */
export const pairingKey = (installationId: string): string => `${pairingPrefix}${installationId}`;
const positionKey = (installationId: string): string =>
  `${WORKER_ENROLLMENT_PREFIX}position:${installationId}`;

const encode = (row: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(row));
const put = (key: string, row: unknown): BatchOperation => ({
  type: 'put',
  key,
  value: encode(row),
});

function parseRow<Row>(schema: z.ZodType<Row>, bytes: Uint8Array): Row {
  try {
    return schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    throw new EnrollmentUnavailableError();
  }
}

/** Which pairing these stored bytes grant, or `undefined` when they grant none or say nothing. */
export function activePairing(
  bytes: Uint8Array,
): { readonly generation: number; readonly keyId: string } | undefined {
  try {
    const { record } = parseRow(pairingRow, bytes);
    return record.state === 'active'
      ? { generation: record.generation, keyId: record.keyId }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Every paired Worker makes its own identifier, in lower case. Weft and the rows compare exactly. */
const isOneSpelling = (installationId: string): boolean =>
  installationId === installationId.toLowerCase();

function provedBy(row: PairingRow, key: MachineKey): boolean {
  return row.record.keyId === key.keyId && timingSafeEqualHex(digest(key.secret), row.keyDigest);
}

const sameDestination = (record: WorkerPairingRecord, destination: Destination): boolean =>
  record.scopeId === destination.scopeId &&
  record.installationId === destination.installationId &&
  record.origin === destination.origin;

function listedState(record: WorkerPairingRecord, now: number): EnrolledWorker['state'] {
  if (record.state === 'revoked' || record.state === 'active') return record.state;
  return record.state === 'confirmed' && record.expiresAt > now ? 'confirmed' : 'expired';
}

/** Why the contract's `state` refusal of a `start` happened, in the client's words. */
function stateRefusal(record: WorkerPairingRecord | undefined, now: number): StartRefusal {
  if (record?.state === 'active') return 'already_paired';
  if (record?.state === 'confirmed' && record.expiresAt > now) return 'attempt_in_progress';
  return 'refused';
}

type StartCommand = Extract<WorkerPairingCommand, { kind: 'start' }>;
type ExchangeCommand = Extract<WorkerPairingCommand, { kind: 'claim' | 'rotate' }>;

/** Enrollment over one storage: what an administrator does, and what a Worker asks. */
export function createWorkerEnrollment(options: WorkerEnrollmentOptions) {
  const { storage, now, presence } = options;

  async function read<Row>(key: string, schema: z.ZodType<Row>): Promise<Held<Row> | undefined> {
    let bytes: Uint8Array | null;
    try {
      bytes = await storage.get(key);
    } catch {
      throw new EnrollmentUnavailableError();
    }
    return bytes === null ? undefined : { key, bytes, row: parseRow(schema, bytes) };
  }

  /**
   * Every row under `prefix` that this host can read. A damaged one, or one a newer version wrote,
   * is left as it is and said, so it never stops the others being used. A request that names its
   * row still reads it alone and is refused, so a skipped row is never taken for an absent one.
   */
  async function readAll<Row>(
    prefix: string,
    schema: z.ZodType<Row>,
    { report = true }: { readonly report?: boolean } = {},
  ): Promise<Held<Row>[]> {
    const found: [string, Uint8Array][] = [];
    try {
      for await (const entry of storage.scan(prefix)) found.push(entry);
    } catch {
      throw new EnrollmentUnavailableError();
    }
    const readable: Held<Row>[] = [];
    for (const [key, bytes] of found) {
      try {
        readable.push({ key, bytes, row: parseRow(schema, bytes) });
      } catch {
        if (!report) continue;
        // A code's key holds its digest, so only a pairing row is named.
        console.warn(
          prefix === pairingPrefix
            ? `Worker enrollment skipped a damaged pairing row for ${key.slice(prefix.length)}.`
            : 'Worker enrollment skipped a damaged code row.',
        );
      }
    }
    return readable;
  }

  /**
   * Writes if every condition still holds, and before `validBefore` on this host's clock. The storage
   * judges a deadline by its own clock, so it is carried over as the time remaining.
   */
  async function write(
    conditions: ConditionalBatchCondition[],
    operations: BatchOperation[],
    validBefore?: number,
  ): Promise<boolean> {
    const deadline = validBefore === undefined ? undefined : Date.now() + (validBefore - now());
    try {
      return await storageConditionalBatch(storage, conditions, operations, deadline);
    } catch {
      throw new EnrollmentUnavailableError();
    }
  }

  /**
   * A write that changes which key opens an installation's socket. Unless it certainly wrote nothing,
   * every socket and attempt under the old record is closed before the caller is answered.
   */
  async function writeAccess(
    installationId: string,
    ...parameters: Parameters<typeof write>
  ): Promise<boolean> {
    let written = true;
    try {
      written = await write(...parameters);
      return written;
    } finally {
      if (written) presence.disconnect(installationId);
    }
  }

  /** The change is committed by now, so a failed record of it never changes the answer. */
  async function note(event: EnrollmentEvent): Promise<void> {
    try {
      await options.audit(event);
    } catch {
      console.warn(`Worker enrollment could not record ${event.type}.`);
    }
  }

  /** The one `scopeId` of this storage, allocated at the first code. */
  async function allocateScope(confirm: () => Promise<void>): Promise<string> {
    const held = await read(scopeKey, scopeRow);
    if (held !== undefined) return held.row.scopeId;
    const scopeId = randomUUID();
    await confirm();
    if (
      await write(
        [{ key: scopeKey, expectedValue: null }],
        [put(scopeKey, { version: 1, scopeId })],
      )
    )
      return scopeId;
    const winner = await read(scopeKey, scopeRow);
    if (winner === undefined) throw new EnrollmentUnavailableError();
    return winner.row.scopeId;
  }

  const scope = async (): Promise<string | undefined> => {
    const held = await read(scopeKey, scopeRow);
    return held?.row.scopeId;
  };

  const forgotten = (code: CodeRow): boolean => now() > code.expiresAt + CODE_MEMORY;

  async function createCode(issuer: EnrollmentMember, label: string, confirm: () => Promise<void>) {
    const scopeId = await allocateScope(confirm);
    for (const stale of await readAll(codePrefix, codeRow)) {
      if (!forgotten(stale.row)) continue;
      await confirm();
      await write(
        [{ key: stale.key, expectedValue: stale.bytes }],
        [{ type: 'delete', key: stale.key }],
      );
    }
    const code = randomBytes(32).toString('base64url');
    const codeId = randomUUID();
    const expiresAt = now() + CODE_LIFETIME;
    const key = `${codePrefix}${digest(code)}`;
    // Written only if no revocation has landed since it was counted, and counted again if one has.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const counted = await read(revocationsKey, revocationsRow);
      const row: CodeRow = {
        version: 1,
        codeId,
        issuer,
        label,
        revocations: counted?.row.count ?? 0,
        expiresAt,
        spent: false,
      };
      await confirm();
      const written = await write(
        [
          { key, expectedValue: null },
          { key: revocationsKey, expectedValue: counted?.bytes ?? null },
        ],
        [put(key, row)],
      );
      if (!written) continue;
      await note({
        type: 'worker.code-created',
        actor: issuer.owner,
        subject: `worker-code:${codeId}`,
        reason: 'requested',
      });
      return { code, codeId, expiresAt, scopeId };
    }
    throw new EnrollmentUnavailableError();
  }

  async function cancelCode(
    caller: EnrollmentMember,
    codeId: string,
    confirm: () => Promise<void>,
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const codes = await readAll(codePrefix, codeRow);
      const held = codes.find((entry) => entry.row.codeId === codeId);
      if (held === undefined || forgotten(held.row)) throw new EnrollmentNotFoundError();
      if (held.row.spent) throw new EnrollmentConflictError('code-used');
      if (now() >= held.row.expiresAt) throw new EnrollmentConflictError('code-expired');
      await confirm();
      const removed = await write(
        [{ key: held.key, expectedValue: held.bytes }],
        [{ type: 'delete', key: held.key }],
      );
      if (!removed) continue;
      await note({
        type: 'worker.code-cancelled',
        actor: caller.owner,
        subject: `worker-code:${codeId}`,
        reason: 'requested',
      });
      return;
    }
    throw new EnrollmentUnavailableError();
  }

  /** What became of a code, by its identifier. A spent one is `used` even past its expiry. */
  async function codeStanding(codeId: string): Promise<CodeStanding> {
    const codes = await readAll(codePrefix, codeRow);
    const row = codes.find((entry) => entry.row.codeId === codeId)?.row;
    if (row === undefined || forgotten(row)) throw new EnrollmentNotFoundError();
    if (row.spent) {
      const { installationId } = row;
      return { state: 'used', ...(installationId === undefined ? {} : { installationId }) };
    }
    return { state: now() >= row.expiresAt ? 'expired' : 'unused' };
  }

  async function list(): Promise<EnrolledWorker[]> {
    const at = now();
    const pairings = await readAll(pairingPrefix, pairingRow);
    let presenceOf: Awaited<ReturnType<WorkerPresence['read']>>;
    try {
      presenceOf = await presence.read();
    } catch {
      throw new EnrollmentUnavailableError();
    }
    return pairings.map(({ row }) => {
      const { installationId, generation, origin } = row.record;
      const state = listedState(row.record, at);
      return {
        installationId,
        label: row.label,
        state,
        generation,
        origin,
        responsibleActorId: row.responsible.actorId,
        ...(state === 'active' ? { presence: presenceOf(installationId) } : {}),
      };
    });
  }

  /**
   * Every `active` pairing, with whom it belongs to, for what an agent file may choose (COR-3670).
   * It is asked for often, so a row that can't be read is left for {@link list} to report.
   */
  async function active(): Promise<ActivePairing[]> {
    const rows = await readAll(pairingPrefix, pairingRow, { report: false });
    const pairings = rows.filter(({ row }) => row.record.state === 'active');
    if (pairings.length === 0) return [];
    const presenceOf = await presence.read({ report: false });
    return Promise.all(
      pairings.map(async ({ row }) => ({
        installationId: row.record.installationId,
        label: row.label,
        owner: row.responsible.owner,
        standing: await options.standing(row.responsible),
        presence: presenceOf(row.record.installationId),
      })),
    );
  }

  /**
   * The scope and the pairing of the Worker whose own socket this is: its key proves an `active`
   * record at the origin it pinned, and whoever paired it is still an administrator. `undefined` for
   * anyone else.
   */
  async function connecting(
    installationId: string,
    origin: string,
    key: MachineKey,
  ): Promise<(WorkerAdmission & { readonly scopeId: string }) | undefined> {
    const scopeId = await scope();
    if (scopeId === undefined || !isOneSpelling(installationId)) return undefined;
    const held = await read(pairingKey(installationId), pairingRow);
    if (
      held === undefined ||
      !provedBy(held.row, key) ||
      !sameDestination(held.row.record, { scopeId, installationId, origin }) ||
      held.row.record.state !== 'active' ||
      (await options.standing(held.row.responsible)) !== 'administrator'
    )
      return undefined;
    const { generation, keyId } = held.row.record;
    return { scopeId, installationId, generation, keyId };
  }

  /**
   * The `active` pairing of one installation, which a model step is sent under (COR-3669), or
   * `undefined` for none. Rejects for a row that can't be read, which is neither.
   */
  async function pairingOf(installationId: string): Promise<StandingPairing | undefined> {
    const held = await read(pairingKey(installationId), pairingRow);
    if (held === undefined || held.row.record.state !== 'active') return undefined;
    const { record, responsible } = held.row;
    return {
      owner: responsible.owner,
      generation: record.generation,
      principal: record.ownerId,
      scopeId: record.scopeId,
      standing: () => options.standing(responsible),
    };
  }

  /**
   * Who paired an installation last and what they call it, whatever became of the pairing (COR-3671),
   * for what an old run says to them. `undefined` for a row that is gone; rejects for one that can't
   * be read.
   */
  async function pairedBy(
    installationId: string,
  ): Promise<{ readonly owner: string; readonly label: string } | undefined> {
    const held = await read(pairingKey(installationId), pairingRow);
    return held && { owner: held.row.responsible.owner, label: held.row.label };
  }

  /**
   * Revokes whatever the record holds now. It names no generation, so a Worker that keeps rotating is
   * read again until the revocation wins.
   */
  async function revoke(
    caller: EnrollmentMember,
    installationId: string,
    confirm: () => Promise<void>,
  ): Promise<void> {
    let held = await read(pairingKey(installationId), pairingRow);
    while (held !== undefined) {
      if (held.row.record.state === 'revoked') {
        // Another host over this storage may have revoked it, or this one without learning so.
        presence.disconnect(installationId);
        return;
      }
      const { record } = held.row;
      const { scopeId, origin, ownerId, generation } = record;
      const planned = decideWorkerPairing(
        record,
        { version: 1, scopeId, installationId, origin, kind: 'revoke', generation },
        { kind: 'owner', scopeId, installationId, origin, ownerId },
        now(),
      );
      if (!planned.ok) throw new EnrollmentUnavailableError();
      const counted = await read(revocationsKey, revocationsRow);
      const count = (counted?.row.count ?? 0) + 1;
      await confirm();
      const at = now();
      const next: PairingRow = {
        ...held.row,
        record: planned.record,
        updatedAt: at,
        revoked: { by: caller, at, count },
      };
      const written = await writeAccess(
        installationId,
        [
          { key: held.key, expectedValue: held.bytes },
          // Two revocations never take the same place.
          { key: revocationsKey, expectedValue: counted?.bytes ?? null },
        ],
        [put(held.key, next), put(revocationsKey, { version: 1, count })],
      );
      if (written) {
        await note({
          type: 'worker.revoked',
          actor: caller.owner,
          subject: `worker:${installationId}`,
          installationId,
          generation,
          reason: 'administrator',
        });
        return;
      }
      const again = await read(held.key, pairingRow);
      const recounted = await read(revocationsKey, revocationsRow);
      // A write refused over unchanged bytes would be refused forever.
      if (
        again !== undefined &&
        Buffer.from(again.bytes).equals(held.bytes) &&
        recounted?.row.count === counted?.row.count
      )
        throw new EnrollmentUnavailableError();
      held = again;
    }
    throw new EnrollmentNotFoundError();
  }

  /** The stored generation, for a destination that matches a record. No standing is checked. */
  async function storedGeneration(destination: Destination): Promise<number> {
    if ((await scope()) !== destination.scopeId) return 0;
    const held = await read(pairingKey(destination.installationId), pairingRow);
    if (held === undefined || !sameDestination(held.row.record, destination)) return 0;
    return held.row.record.generation;
  }

  /** What the holder of a record's key is told, or `undefined` for anyone else. */
  async function observe(destination: Destination, attemptId: string, key: MachineKey) {
    if ((await scope()) !== destination.scopeId) return undefined;
    const held = await read(pairingKey(destination.installationId), pairingRow);
    if (held === undefined || !provedBy(held.row, key)) return undefined;
    const { record, responsible } = held.row;
    const status = observeWorkerPairing(record, {
      kind: 'machine',
      ...destination,
      ownerId: record.ownerId,
      keyId: key.keyId,
      attemptId,
    });
    if (status === undefined) return undefined;
    // Telling a key holder `revoked` only takes authority away, so standing does not delay it.
    if (status.state === 'revoked') return { status, principalId: record.ownerId };
    if ((await options.standing(responsible)) !== 'administrator')
      throw new EnrollmentUnavailableError();
    return {
      status,
      principalId: record.ownerId,
      ...(status.state === 'active' ? { grantExpiresAt: now() + GRANT_LIFETIME } : {}),
    };
  }

  /**
   * Whether the home that presents this position may go on, or is an older copy of one that has run
   * since. `take` keeps an accepted position, conditional on both rows it was judged from, so two
   * hosts never accept different markers for one count. `compare` only answers. `undefined` for
   * anyone `observe` would not answer, and for a pairing that isn't active. No clock is read.
   */
  async function position(
    destination: Destination,
    attemptId: string,
    key: MachineKey,
    presented: { readonly count: number; readonly marker: string },
    mode: 'take' | 'compare',
  ): Promise<{ readonly accepted: boolean } | undefined> {
    if ((await scope()) !== destination.scopeId) return undefined;
    const { installationId } = destination;
    const next = { attemptId, count: presented.count, marker: presented.marker };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const held = await read(pairingKey(installationId), pairingRow);
      if (
        held === undefined ||
        !provedBy(held.row, key) ||
        !sameDestination(held.row.record, destination) ||
        held.row.record.attemptId !== attemptId ||
        held.row.record.state !== 'active'
      )
        return undefined;
      const { record, responsible } = held.row;
      if ((await options.standing(responsible)) !== 'administrator')
        throw new EnrollmentUnavailableError();
      const stands = await read(positionKey(installationId), positionRow);
      const decision = decideWorkerPosition(stands?.row, next);
      if (decision === 'refused') {
        if (mode === 'take')
          await note({
            type: 'worker.refused',
            actor: responsible.owner,
            subject: `worker:${installationId}`,
            installationId,
            generation: record.generation,
            reason: 'old_copy',
          });
        return { accepted: false };
      }
      if (decision === 'same' || mode === 'compare') return { accepted: true };
      const kept = await write(
        [
          { key: held.key, expectedValue: held.bytes },
          { key: positionKey(installationId), expectedValue: stands?.bytes ?? null },
        ],
        [put(positionKey(installationId), { version: 1, ...next })],
      );
      if (kept) return { accepted: true };
    }
    throw new EnrollmentUnavailableError();
  }

  /** `start` and its confirmation in one write, which also spends the code. */
  async function start(
    command: StartCommand,
    code: string | undefined,
    key: MachineKey,
  ): Promise<CommandAnswer> {
    const { scopeId, installationId, origin, attemptId } = command;
    const destination = { scopeId, installationId, origin };
    if ((await scope()) !== scopeId) return { ok: false, reason: 'refused' };
    let revokedAtFirstRead: boolean | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const issued =
        code === undefined ? undefined : await read(`${codePrefix}${digest(code)}`, codeRow);
      if (issued === undefined || forgotten(issued.row))
        return { ok: false, reason: 'code_unknown' };
      const { issuer, label } = issued.row;
      const refuse = async (reason: StartRefusal, at = 0): Promise<CommandAnswer> => {
        await note({
          type: 'worker.refused',
          actor: issuer.owner,
          subject: `worker:${installationId}`,
          installationId,
          generation: at,
          reason,
        });
        return { ok: false, reason };
      };
      if (issued.row.spent) return refuse('code_used');
      if (now() >= issued.row.expiresAt) return refuse('code_expired');
      const standing = await options.standing(issuer);
      if (standing === 'unknown') throw new EnrollmentUnavailableError();
      if (standing !== 'administrator' || !isOneSpelling(installationId)) return refuse('refused');

      const held = await read(pairingKey(installationId), pairingRow);
      const current = held?.row.record;
      const revoked = current?.state === 'revoked';
      // A `start` that lost to a revocation is not judged again.
      if (revoked && revokedAtFirstRead === false) return refuse('refused', current.generation);
      revokedAtFirstRead ??= revoked;
      if (held !== undefined) {
        const { responsible, revoked: revocation, record } = held.row;
        if (
          !sameDestination(record, destination) ||
          responsible.owner !== issuer.owner ||
          responsible.actorId !== issuer.actorId ||
          // A code from before a revocation does not undo it.
          (revocation !== undefined && issued.row.revocations < revocation.count)
        )
          return refuse('refused', record.generation);
      }

      const principal = await read(principalKey(issuer.owner), principalRow);
      const principalId = principal?.row.principalId ?? randomUUID();
      const at = now();
      const started = decideWorkerPairing(
        current,
        command,
        { kind: 'machine', ...destination, ownerId: principalId, attemptId, keyId: key.keyId },
        at,
      );
      if (!started.ok)
        return refuse(
          started.code === 'state' ? stateRefusal(current, at) : 'refused',
          current?.generation ?? 0,
        );
      // The code is the administrator's approval, so the attempt is confirmed as it starts.
      const confirmed = decideWorkerPairing(
        started.record,
        {
          version: 1,
          ...destination,
          kind: 'confirm',
          attemptId,
          generation: started.record.generation,
        },
        { kind: 'owner', ...destination, ownerId: principalId, attemptId },
        at,
      );
      if (!confirmed.ok) return refuse('refused', current?.generation ?? 0);

      const principalName = principalKey(issuer.owner);
      const pairing = pairingKey(installationId);
      const row: PairingRow = {
        version: 1,
        record: confirmed.record,
        keyDigest: digest(key.secret),
        responsible: issuer,
        label,
        startedAt: at,
        updatedAt: at,
        ...(held?.row.revoked === undefined ? {} : { revoked: held.row.revoked }),
      };
      const committed = await writeAccess(
        installationId,
        [
          { key: issued.key, expectedValue: issued.bytes },
          { key: pairing, expectedValue: held?.bytes ?? null },
          { key: principalName, expectedValue: principal?.bytes ?? null },
        ],
        [
          put(issued.key, { ...issued.row, spent: true, installationId }),
          put(pairing, row),
          // Pairing again begins a new position, whatever the last one was.
          { type: 'delete', key: positionKey(installationId) },
          ...(principal === undefined ? [put(principalName, { version: 1, principalId })] : []),
        ],
        issued.row.expiresAt,
      );
      if (!committed) continue;
      await note({
        type: 'worker.paired',
        actor: issuer.owner,
        subject: `worker:${installationId}`,
        installationId,
        generation: row.record.generation,
        reason: 'code',
      });
      return { ok: true };
    }
    throw new EnrollmentUnavailableError();
  }

  /** `claim` and `rotate`, by the holder of the record's key. */
  async function exchange(
    command: ExchangeCommand,
    key: MachineKey,
    replacement: MachineKey | undefined,
  ): Promise<CommandAnswer> {
    const { scopeId, installationId, origin } = command;
    const destination = { scopeId, installationId, origin };
    const refused = { ok: false, reason: 'refused' } as const;
    // A claim changes no key, and nothing connects before it.
    const replace: typeof write = (...parameters) =>
      command.kind === 'rotate' ? writeAccess(installationId, ...parameters) : write(...parameters);
    if ((await scope()) !== scopeId) return refused;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const held = await read(pairingKey(installationId), pairingRow);
      if (
        held === undefined ||
        !provedBy(held.row, key) ||
        !sameDestination(held.row.record, destination)
      )
        return refused;
      const { record, responsible } = held.row;
      const event = {
        actor: responsible.owner,
        subject: `worker:${installationId}`,
        installationId,
        generation: record.generation,
      };
      const refuse = async (): Promise<CommandAnswer> => {
        await note({ ...event, type: 'worker.refused', reason: 'refused' });
        return refused;
      };
      if (record.state === 'revoked') return refuse();
      if ((await options.standing(responsible)) !== 'administrator')
        throw new EnrollmentUnavailableError();
      const result = await applyWorkerPairing(
        {
          load: async () => ({ revision: held.key, record }),
          commit: (_binding, _revision, next, _authority, validBefore) =>
            replace(
              [{ key: held.key, expectedValue: held.bytes }],
              [
                put(held.key, {
                  ...held.row,
                  record: next,
                  keyDigest:
                    replacement === undefined ? held.row.keyDigest : digest(replacement.secret),
                  updatedAt: now(),
                }),
              ],
              validBefore,
            ),
        },
        command,
        {
          kind: 'machine',
          ...destination,
          ownerId: record.ownerId,
          keyId: key.keyId,
          ...(command.kind === 'claim' ? { attemptId: command.attemptId } : {}),
          ...(replacement === undefined ? {} : { replacementKeyId: replacement.keyId }),
        },
        now(),
      );
      if (result.ok) {
        if (command.kind === 'rotate')
          await note({
            ...event,
            type: 'worker.rotated',
            generation: result.status.generation,
            reason: 'key',
          });
        else options.onClaimed?.();
        return { ok: true };
      }
      if (result.code === 'unavailable') throw new EnrollmentUnavailableError();
      if (result.code !== 'conflict') return refuse();
    }
    throw new EnrollmentUnavailableError();
  }

  return {
    createCode,
    codeStanding,
    cancelCode,
    list,
    active,
    revoke,
    storedGeneration,
    observe,
    position,
    start,
    exchange,
    connecting,
    pairingOf,
    pairedBy,
  };
}

/** See {@link createWorkerEnrollment}. */
export type WorkerEnrollment = ReturnType<typeof createWorkerEnrollment>;
