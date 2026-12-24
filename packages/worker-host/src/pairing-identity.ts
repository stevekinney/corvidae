/**
 * What identifies a pairing, in one place: the control plane (origin and scope together) and the
 * principal it bound. The stored binding and a user's connection approval are compared here.
 *
 * An origin is never rewritten. The pairing contract accepts only the canonical form, so two
 * spellings of one address are not equal: one of them is not an origin at all.
 *
 * @module pairing-identity
 */
import {
  parseWorkerPairingCommand,
  WORKER_CONTRACT_VERSION,
} from '@lostgradient/backchannel/worker-contracts';
import { z } from 'zod';

/** One control plane, named as the binding stores it. */
export type ControlPlane = Readonly<{ origin: string; scopeId: string }>;

/** The pairing contract's own judgment of an origin and a scope. */
export function isControlPlane({ origin, scopeId }: ControlPlane): boolean {
  return parseWorkerPairingCommand({
    version: WORKER_CONTRACT_VERSION,
    kind: 'start',
    origin,
    scopeId,
    installationId: scopeId,
    attemptId: scopeId,
    previousGeneration: 0,
  }).ok;
}

export function sameControlPlane(left: ControlPlane, right: ControlPlane): boolean {
  return left.origin === right.origin && left.scopeId === right.scopeId;
}

/** The one list of parts: the type, the validation and the comparison all come from it. */
const pairingIdentity = z.object({
  /** The control plane's exact origin. */
  origin: z.string(),
  /** The deployment scope on that control plane. */
  scope: z.uuid(),
  /** The person that control plane bound. */
  principal: z.uuid(),
});

export type WorkerPairingIdentity = Readonly<z.infer<typeof pairingIdentity>>;

const parts = pairingIdentity.keyof().options;

/**
 * Whether both name the same pairing. A side with a part missing or malformed matches nothing, not
 * even a side that is wrong in the same way.
 */
export function samePairing(left: WorkerPairingIdentity, right: WorkerPairingIdentity): boolean {
  const read = pairingIdentity.safeParse(left);
  return (
    read.success &&
    isControlPlane({ origin: read.data.origin, scopeId: read.data.scope }) &&
    parts.every((part) => read.data[part] === right[part])
  );
}
