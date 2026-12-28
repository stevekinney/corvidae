import {
  WorkerPairingStatusSchema,
  WorkerPositionAnswerSchema,
  type WorkerPairingCommand,
  type WorkerPositionRequest,
} from '@lostgradient/backchannel/worker-contracts';
import { z } from 'zod';

import { ownData } from './enrollment-record.ts';
import { port, Refusal } from './enrollment-store.ts';
import type {
  WorkerController,
  WorkerControllerView,
  WorkerCredential,
  WorkerDestination,
} from './types.ts';

const viewSchema = z.strictObject({
  status: WorkerPairingStatusSchema,
  principalId: z.uuid().optional(),
  grantExpiresAt: z.int().min(0).optional(),
});

/**
 * Reads the controller's status for one attempt. An answer about another destination or attempt is
 * refused, so a replayed or misrouted answer never describes this binding.
 */
export async function observeAttempt(
  controller: WorkerController,
  destination: WorkerDestination,
  attemptId: string,
  credential: WorkerCredential,
): Promise<WorkerControllerView | undefined> {
  const answer = await port('controller_unavailable', () =>
    controller.observe({ ...destination, attemptId }, credential),
  );
  if (answer === undefined) return undefined;
  const parsed = viewSchema.safeParse(ownData(answer));
  if (!parsed.success) throw new Refusal('controller_refused');
  const { status } = parsed.data;
  if (
    status.attemptId !== attemptId ||
    status.origin !== destination.origin ||
    status.scopeId !== destination.scopeId ||
    status.installationId !== destination.installationId
  ) {
    throw new Refusal('controller_refused');
  }
  return parsed.data as WorkerControllerView;
}

/** Sends one command and reports only whether the controller accepted it. */
export async function sendCommand(
  controller: WorkerController,
  command: WorkerPairingCommand,
  proof: Parameters<WorkerController['send']>[1],
): Promise<boolean> {
  const answer = await port('controller_unavailable', () => controller.send(command, proof));
  return (ownData(answer) as { ok?: unknown } | null | undefined)?.ok === true;
}

/**
 * Presents a position. `unusable` is an answer that says neither: the controller has no such
 * question, no active binding for this attempt, or did not answer in the contract's shape.
 */
export async function presentPosition(
  controller: WorkerController,
  request: WorkerPositionRequest,
  credential: WorkerCredential,
): Promise<'accepted' | 'refused' | 'unusable'> {
  const answer = await port('controller_unavailable', () =>
    controller.position(request, credential),
  );
  const parsed = WorkerPositionAnswerSchema.safeParse(ownData(answer));
  if (!parsed.success) return 'unusable';
  return parsed.data.accepted ? 'accepted' : 'refused';
}

export type ActiveJudgement =
  | Readonly<{ kind: 'current'; grantExpiresAt: number }>
  | Readonly<{ kind: 'revoked' }>
  | Readonly<{ kind: 'superseded' }>
  | Readonly<{ kind: 'principal' }>
  | Readonly<{ kind: 'unusable' }>;

/** Judges the controller's answer about a binding this host holds as active. */
export function judgeActive(
  view: WorkerControllerView | undefined,
  binding: Readonly<{ generation: number; principalId: string }>,
): ActiveJudgement {
  if (!view) return { kind: 'unusable' };
  const { status, principalId, grantExpiresAt } = view;
  if (status.generation > binding.generation) return { kind: 'superseded' };
  // A lower generation is an old answer. It neither revokes nor admits.
  if (status.generation < binding.generation) return { kind: 'unusable' };
  if (status.state === 'revoked') return { kind: 'revoked' };
  if (status.state !== 'active' || grantExpiresAt === undefined) return { kind: 'unusable' };
  if (principalId !== binding.principalId) return { kind: 'principal' };
  return { kind: 'current', grantExpiresAt };
}
