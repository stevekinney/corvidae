import { z } from 'zod';

import { parseStrict, parseStrictText } from './worker-contract-parse.ts';
import { WORKER_CONTRACT_VERSION } from './worker-contract-schemas.ts';

/** Server time in milliseconds. At the expiry instant an attempt is already closed. */
export const WORKER_PAIRING_LIFETIME_MS = 5 * 60 * 1000;
const MAXIMUM_GENERATION = 2_147_483_647;
const generation = z.int().min(1).max(MAXIMUM_GENERATION);
const highWater = z.int().min(0).max(MAXIMUM_GENERATION);
const timestamp = z.int().min(0).max(4_102_444_800_000);
const id = z.uuid();
const origin = z
  .string()
  .max(255)
  .refine((value) => {
    try {
      const parsed = new URL(value);
      const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(parsed.hostname);
      return (
        parsed.origin === value &&
        (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback))
      );
    } catch {
      return false;
    }
  });

const destination = { scopeId: id, installationId: id, origin };
const envelope = { version: z.literal(WORKER_CONTRACT_VERSION), ...destination };
const exchange = { ...envelope, attemptId: id, generation };
const ownerAuthority = { ...destination, ownerId: id };

/** Public request metadata. The host verifies private code and proof out of band. */
export const WorkerPairingCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...envelope,
    kind: z.literal('start'),
    attemptId: id,
    previousGeneration: highWater,
  }),
  z.strictObject({ ...exchange, kind: z.literal('confirm') }),
  z.strictObject({ ...exchange, kind: z.literal('claim') }),
  z.strictObject({ ...envelope, kind: z.literal('rotate'), generation }),
  z.strictObject({ ...envelope, kind: z.literal('revoke'), generation }),
]);
/** Version 1 metadata for one pairing transition. */
export type WorkerPairingCommand = z.infer<typeof WorkerPairingCommandSchema>;

/** Parse pairing metadata without echoing invalid input. */
export function parseWorkerPairingCommand(input: unknown) {
  return parseStrict(WorkerPairingCommandSchema, input);
}

/** Parse a pairing request from JSON and reject duplicate keys. */
export function parseWorkerPairingCommandText(text: string) {
  return parseStrictText(WorkerPairingCommandSchema, text);
}

/**
 * Host-verified facts, never built directly from the command. The host checks current owner
 * standing for both actor kinds. For an enrollment exchange, the attempt ID binds a checked
 * confirmation or machine proof to this exchange. Key IDs are opaque handles, not key material.
 */
const WorkerPairingAuthoritySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...ownerAuthority, kind: z.literal('owner'), attemptId: id.optional() }),
  z.strictObject({
    ...ownerAuthority,
    kind: z.literal('machine'),
    attemptId: id.optional(),
    keyId: id,
    replacementKeyId: id.optional(),
  }),
]);
/** Facts resolved by an authenticated host for one scope and installation. */
export type WorkerPairingAuthority = z.infer<typeof WorkerPairingAuthoritySchema>;

const stored = { ...exchange, ownerId: id, keyId: id };
const WorkerPairingRecordSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...stored, state: z.literal('pending'), expiresAt: timestamp }),
  z.strictObject({ ...stored, state: z.literal('confirmed'), expiresAt: timestamp }),
  z.strictObject({ ...stored, state: z.literal('active') }),
  z.strictObject({ ...stored, state: z.literal('revoked') }),
]);
/** A durable binding with a generation and a public credential handle. */
export type WorkerPairingRecord = z.infer<typeof WorkerPairingRecordSchema>;

/** Closed version 1 shape for the public phase of an authenticated pairing. */
export const WorkerPairingStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...exchange, state: z.literal('pending'), expiresAt: timestamp }),
  z.strictObject({ ...exchange, state: z.literal('confirmed'), expiresAt: timestamp }),
  z.strictObject({ ...exchange, state: z.literal('active') }),
  z.strictObject({ ...exchange, state: z.literal('revoked') }),
]);
/** The public phase and scope shown to an authenticated caller. */
export type WorkerPairingStatus = z.infer<typeof WorkerPairingStatusSchema>;

type Destination = Pick<WorkerPairingCommand, 'scopeId' | 'installationId' | 'origin'>;
type Refusal =
  'invalid' | 'denied' | 'expired' | 'state' | 'generation' | 'conflict' | 'unavailable';
/** A planned record to commit or a bounded refusal that contains no input. */
export type WorkerPairingTransition =
  Readonly<{ ok: false; code: Refusal }> | Readonly<{ ok: true; record: WorkerPairingRecord }>;

function refusal(code: Refusal): Extract<WorkerPairingTransition, { ok: false }> {
  return { ok: false, code };
}

function sameDestination(left: Destination, right: Destination): boolean {
  return (
    left.scopeId === right.scopeId &&
    left.installationId === right.installationId &&
    left.origin === right.origin
  );
}

function statusOf(record: WorkerPairingRecord): WorkerPairingStatus {
  const common = {
    version: record.version,
    scopeId: record.scopeId,
    installationId: record.installationId,
    origin: record.origin,
    attemptId: record.attemptId,
    generation: record.generation,
  };
  if (record.state === 'pending' || record.state === 'confirmed') {
    return { ...common, state: record.state, expiresAt: record.expiresAt };
  }
  return { ...common, state: record.state };
}

/** Authenticated recovery after an ambiguous response. It never grants authority or returns a key. */
export function observeWorkerPairing(
  input: WorkerPairingRecord,
  actor: WorkerPairingAuthority,
): WorkerPairingStatus | undefined {
  const record = WorkerPairingRecordSchema.safeParse(input);
  const authority = WorkerPairingAuthoritySchema.safeParse(actor);
  if (!record.success || !authority.success) return undefined;
  const current = record.data;
  const verified = authority.data;
  if (!sameDestination(current, verified) || current.ownerId !== verified.ownerId) return undefined;
  if (
    verified.kind === 'machine' &&
    (current.keyId !== verified.keyId || current.attemptId !== verified.attemptId)
  )
    return undefined;
  return statusOf(current);
}

/**
 * Check a verified machine proof against the current registration and generation. Calling this
 * does not resolve a key or check membership. The host supplies current authority and storage.
 */
export function authorizeWorkerPairing(
  record: WorkerPairingRecord,
  actor: WorkerPairingAuthority,
  expectedGeneration: number,
): boolean {
  const verified = WorkerPairingAuthoritySchema.safeParse(actor);
  const current = WorkerPairingRecordSchema.safeParse(record);
  return (
    verified.success &&
    current.success &&
    verified.data.kind === 'machine' &&
    current.data.state === 'active' &&
    current.data.generation === expectedGeneration &&
    current.data.keyId === verified.data.keyId &&
    current.data.ownerId === verified.data.ownerId &&
    sameDestination(current.data, verified.data)
  );
}

function planStart(
  current: WorkerPairingRecord | undefined,
  command: Extract<WorkerPairingCommand, { kind: 'start' }>,
  actor: WorkerPairingAuthority,
  now: number,
): WorkerPairingTransition {
  if (actor.kind !== 'machine' || actor.attemptId !== command.attemptId) return refusal('denied');
  const previous = current?.generation ?? 0;
  if (previous !== command.previousGeneration || previous === MAXIMUM_GENERATION)
    return refusal('generation');
  if (current) {
    const open = current.state === 'pending' || current.state === 'confirmed';
    if (
      current.attemptId === command.attemptId ||
      current.state === 'active' ||
      (current.state === 'revoked' && current.keyId === actor.keyId) ||
      (open && now < current.expiresAt)
    )
      return refusal('state');
  }
  const expiresAt = now + WORKER_PAIRING_LIFETIME_MS;
  if (!timestamp.safeParse(expiresAt).success) return refusal('invalid');
  return {
    ok: true,
    record: {
      version: command.version,
      scopeId: command.scopeId,
      installationId: command.installationId,
      origin: command.origin,
      attemptId: command.attemptId,
      ownerId: actor.ownerId,
      keyId: actor.keyId,
      generation: previous + 1,
      state: 'pending',
      expiresAt,
    },
  };
}

function planTransition(
  current: WorkerPairingRecord | undefined,
  command: WorkerPairingCommand,
  actor: WorkerPairingAuthority,
  now: number,
): WorkerPairingTransition {
  if (
    !sameDestination(command, actor) ||
    (current && (!sameDestination(current, actor) || current.ownerId !== actor.ownerId))
  )
    return refusal('denied');
  if (command.kind === 'start') return planStart(current, command, actor, now);
  if (!current) return refusal('state');
  if (command.generation !== current.generation) return refusal('generation');

  if (command.kind === 'confirm' || command.kind === 'claim') {
    if (command.attemptId !== current.attemptId || actor.attemptId !== current.attemptId)
      return refusal('denied');
    if (
      command.kind === 'confirm'
        ? actor.kind !== 'owner'
        : actor.kind !== 'machine' || actor.keyId !== current.keyId
    )
      return refusal('denied');
    if (current.state !== 'pending' && current.state !== 'confirmed') return refusal('state');
    if (now >= current.expiresAt) return refusal('expired');
    if (command.kind === 'confirm' && current.state === 'pending')
      return { ok: true, record: { ...current, state: 'confirmed' } };
    if (command.kind === 'claim' && current.state === 'confirmed') {
      const { expiresAt: _expiresAt, ...binding } = current;
      return { ok: true, record: { ...binding, state: 'active' } };
    }
    return refusal('state');
  }

  if (command.kind === 'revoke') {
    if (actor.kind !== 'owner') return refusal('denied');
    if (current.state === 'revoked') return refusal('state');
    // Drop the enrollment expiry while keeping the generation fence.
    const { expiresAt: _expiresAt, ...binding } = { ...current, expiresAt: undefined };
    return { ok: true, record: { ...binding, state: 'revoked' } };
  }

  if (
    actor.kind !== 'machine' ||
    actor.keyId !== current.keyId ||
    !actor.replacementKeyId ||
    actor.replacementKeyId === actor.keyId
  )
    return refusal('denied');
  if (current.state !== 'active') return refusal('state');
  if (current.generation === MAXIMUM_GENERATION) return refusal('generation');
  return {
    ok: true,
    record: {
      ...current,
      keyId: actor.replacementKeyId,
      generation: current.generation + 1,
    },
  };
}

/** Plan in a host transaction that rechecks authority and persists the transition atomically. */
export function decideWorkerPairing(
  current: WorkerPairingRecord | undefined,
  input: unknown,
  authority: WorkerPairingAuthority,
  now: number,
): WorkerPairingTransition {
  const command = parseWorkerPairingCommand(input);
  const actor = WorkerPairingAuthoritySchema.safeParse(authority);
  const record = WorkerPairingRecordSchema.optional().safeParse(current);
  if (!command.ok || !actor.success || !record.success || !timestamp.safeParse(now).success)
    return refusal('invalid');
  return planTransition(record.data, command.value, actor.data, now);
}

type BindingKey = Pick<Destination, 'scopeId' | 'installationId'>;
type LoadedBinding = Readonly<{ revision: string; record: WorkerPairingRecord }>;

/**
 * Storage reads current primary data. In the same commit, recheck revision, current authority
 * and the exclusive deadline if present. Include any host registration write in that commit.
 */
export type WorkerPairingStore = {
  /** Read a current primary binding or report that it has never been allocated. */
  load(key: BindingKey): Promise<LoadedBinding | undefined>;
  /** Compare the revision and authority before persisting all parts of the transition. */
  commit(
    key: BindingKey,
    expectedRevision: string | undefined,
    record: WorkerPairingRecord,
    authority: WorkerPairingAuthority,
    validBefore: number | undefined,
  ): Promise<boolean>;
};

/** Apply one transition. An ambiguous commit is recovered through an authenticated status read. */
export async function applyWorkerPairing(
  store: WorkerPairingStore,
  input: unknown,
  authority: WorkerPairingAuthority,
  now: number,
): Promise<
  | Extract<WorkerPairingTransition, { ok: false }>
  | Readonly<{ ok: true; status: WorkerPairingStatus }>
> {
  const command = parseWorkerPairingCommand(input);
  const actor = WorkerPairingAuthoritySchema.safeParse(authority);
  if (!command.ok || !actor.success || !timestamp.safeParse(now).success) return refusal('invalid');
  if (!sameDestination(command.value, actor.data)) return refusal('denied');
  const key = { scopeId: actor.data.scopeId, installationId: actor.data.installationId };
  try {
    const loaded = await store.load(key);
    const current = WorkerPairingRecordSchema.optional().safeParse(loaded?.record);
    if (!current.success) return refusal('unavailable');
    const planned = planTransition(current.data, command.value, actor.data, now);
    if (!planned.ok) return planned;
    const timed = command.value.kind === 'start' ? planned.record : current.data;
    const validBefore =
      timed && 'expiresAt' in timed && command.value.kind !== 'revoke'
        ? timed.expiresAt
        : undefined;
    const status = statusOf(planned.record);
    if (!(await store.commit(key, loaded?.revision, planned.record, actor.data, validBefore)))
      return refusal('conflict');
    return { ok: true, status };
  } catch {
    return refusal('unavailable');
  }
}
