import { z } from 'zod';

/**
 * The stored enrollment record, version 1. This is a persisted format: a released field is never
 * renamed, reordered or given a new meaning, and a change after release needs a new version. It holds opaque
 * handles only. A secret is never a field of it; `secretReference` names a secret-store entry.
 *
 * @module enrollment-record
 */

/** The only record version this module reads or writes. */
export const ENROLLMENT_RECORD_VERSION = 1;

const MAXIMUM_GENERATION = 2_147_483_647;
const counter = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const generation = z.int().min(0).max(MAXIMUM_GENERATION);
const identifier = z.uuid();
const reference = z.string().regex(/^worker-host\/[0-9a-f-]{36}$/);
const controlPlane = z.strictObject({
  origin: z.string().min(1).max(255),
  scopeId: identifier,
});
const credentialHandle = { keyId: identifier, secretReference: reference };
const attempt = {
  ...credentialHandle,
  attemptId: identifier,
  previousGeneration: generation,
};
const staged = z.strictObject(credentialHandle);

/** The lifecycle of the one binding an installation may hold. */
const EnrollmentBindingSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('unpaired') }),
  z.strictObject({ state: z.literal('pairing'), ...attempt }),
  z.strictObject({ state: z.literal('confirmed'), ...attempt, principalId: identifier }),
  z.strictObject({
    state: z.literal('active'),
    ...credentialHandle,
    attemptId: identifier,
    principalId: identifier,
    staged: staged.optional(),
  }),
  z.strictObject({
    state: z.literal('revoked'),
    attemptId: identifier,
    principalId: identifier,
  }),
  z.strictObject({
    state: z.literal('unpairing'),
    ...credentialHandle,
    attemptId: identifier,
    revokeGeneration: generation,
    staged: staged.optional(),
  }),
]);
export type EnrollmentBinding = z.infer<typeof EnrollmentBindingSchema>;

const EnrollmentRecordSchema = z.strictObject({
  version: z.literal(ENROLLMENT_RECORD_VERSION),
  /** Grows with every write, so no two writes ever produce the same bytes. */
  revision: counter,
  installationId: identifier,
  /** The one control plane the binding, or the last attempt at one, is with. */
  controlPlane,
  /** The highest pairing generation that control plane has confirmed. It never decreases for it. */
  generation,
  /** Grows with every admitted session, so a newer session fences every older one. */
  session: counter,
  /** Secret references that are no longer used and may still hold a secret. */
  discard: z.array(reference).max(1024),
  /**
   * What the last completed unpair learned from the controller, so a retry can report it. Absent
   * when nothing was unpaired, and removed when a new binding becomes active.
   */
  unpairedRevocation: z.enum(['confirmed', 'unconfirmed']).optional(),
  binding: EnrollmentBindingSchema,
});
export type EnrollmentRecord = z.infer<typeof EnrollmentRecordSchema>;

/**
 * Copies a value into null-prototype data, reading own enumerable data properties only, so an
 * inherited value or an accessor never reaches a schema. Depth is bounded.
 */
export function ownData(input: unknown, depth = 0): unknown {
  if (input === null || typeof input !== 'object') return input;
  if (depth > 6) return undefined;
  if (Array.isArray(input)) {
    return Array.from({ length: input.length }, (_, index) =>
      ownData(Object.getOwnPropertyDescriptor(input, index)?.value, depth + 1),
    );
  }
  const copy = Object.create(null) as Record<string, unknown>;
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(input))) {
    if (descriptor.enumerable) copy[key] = ownData(descriptor.value, depth + 1);
  }
  return copy;
}

/** The canonical bytes of a record. Field order follows the schema, never the caller's object. */
export function encodeEnrollmentRecord(record: EnrollmentRecord): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(EnrollmentRecordSchema.parse(ownData(record))));
}

export type DecodedEnrollmentRecord =
  | Readonly<{ ok: true; record: EnrollmentRecord }>
  | Readonly<{ ok: false; code: 'unsupported_version' | 'invalid_record' }>;

const invalid = { ok: false, code: 'invalid_record' } as const;

/**
 * Strictly reads stored bytes. Only the canonical encoding is accepted, so an unknown key, a
 * repeated key or a reordered field is refused, and every field of the result is an own property of
 * the stored text, never one from a prototype. A newer version is reported as such.
 */
export function decodeEnrollmentRecord(bytes: Uint8Array): DecodedEnrollmentRecord {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Zod validates a missing field against an inherited one, so it reads a null-prototype copy.
    value = ownData(JSON.parse(text));
  } catch {
    return invalid;
  }
  if (value === null || typeof value !== 'object') return invalid;
  const version = Object.getOwnPropertyDescriptor(value, 'version')?.value as unknown;
  if (typeof version === 'number' && version > ENROLLMENT_RECORD_VERSION) {
    return { ok: false, code: 'unsupported_version' };
  }
  const parsed = EnrollmentRecordSchema.safeParse(value);
  if (!parsed.success || JSON.stringify(parsed.data) !== text) return invalid;
  return { ok: true, record: parsed.data };
}
