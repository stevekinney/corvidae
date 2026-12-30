/**
 * What a paired Worker's socket may do at Weft, by the stored pairing (COR-3273, COR-3679).
 *
 * Several hosts may share one storage, and a pairing can change at any of them. So nothing here is
 * remembered: a registration reads the pairing row, and a claim or an answer is written only while
 * the row still has the bytes that were read for it. A row that cannot be read is neither a yes nor
 * a removal: a registration is refused for now, and a claim or an answer waits.
 *
 * @module worker-access
 */

import {
  principalFromApiKey,
  type AuthenticatedPrincipal,
  type Principal,
} from '@lostgradient/backchannel';
import type { ConditionalBatchCondition, Storage } from '@lostgradient/storage';
import type {
  TaskCommitGuard,
  TaskQueueAuthorizer,
  WorkerAdmissionPolicy,
} from '@lostgradient/weft';
import { z } from 'zod';

import {
  installationOfDeployment,
  installationOfQueue,
  personalDeployment,
  personalQueue,
} from '~/src/lib/personal-queue.ts';
import { isPlainText } from '~/src/lib/plain-text.ts';
import { activePairing, pairingKey } from './worker-enrollment.ts';

/** The most of a Worker's own words this host keeps. */
export const workerText = z.string().min(1).max(256).refine(isPlainText);

/** The pairing a session was let in with. Pairing again and a key change both make another one. */
export type WorkerAdmission = {
  /** The installation the Worker runs in, which also names its own queue. */
  readonly installationId: string;
  /** Which pairing of that installation this is, so an earlier one no longer counts. */
  readonly generation: number;
  /** The public handle of the key the Worker proved, never the secret. */
  readonly keyId: string;
};

const ADMITTED = /^worker-([^/]+)\/(\d+)\/([^/]+)$/;

/**
 * Who Weft takes a session for. The subject names the pairing, because Weft hands back a copy of the
 * principal and nothing that could be looked up by identity. Only the relay's own keys give one.
 */
export const principalOfAdmission = ({
  installationId,
  generation,
  keyId,
}: WorkerAdmission): AuthenticatedPrincipal =>
  principalFromApiKey({
    subject: `${personalQueue(installationId)}/${generation}/${keyId}`,
    scopes: ['workers:write'],
  });

/** The pairing `principal` was let in with, or `undefined` for anyone but a paired Worker. */
function admissionOf(principal: Principal | undefined): WorkerAdmission | undefined {
  if (principal?.method !== 'api-key') return undefined;
  const [, installationId, generation, keyId] = ADMITTED.exec(principal.subject ?? '') ?? [];
  return installationId === undefined || generation === undefined || keyId === undefined
    ? undefined
    : { installationId, generation: Number(generation), keyId };
}

/** The pairing `principal` was let in with, when this queue is its own. */
function ownerOf(principal: Principal | undefined, queue: string): WorkerAdmission | undefined {
  const admission = admissionOf(principal);
  return admission !== undefined && personalQueue(admission.installationId) === queue
    ? admission
    : undefined;
}

/** Whether `principal` has a paired Worker's name, however it proved it. */
const namedAsWorker = (principal: Principal | undefined): boolean =>
  principal !== undefined &&
  'subject' in principal &&
  installationOfQueue((principal.subject ?? '').split('/', 1)[0]!) !== undefined;

/** A paired Worker's queue is its own, over WebSocket alone, and it has no other. */
export const authorizeTaskQueue: TaskQueueAuthorizer = ({ principal, queue, transport }) =>
  installationOfQueue(queue) === undefined
    ? !namedAsWorker(principal)
    : transport === 'websocket' && ownerOf(principal, queue) !== undefined;

/** The checks that read the pairing rows of `storage`. */
export function createWorkerAccess(storage: Pick<Storage, 'get'>) {
  /** That the pairing still stands, as a condition of a write. Rejects when it cannot be read. */
  async function standing(
    admission: WorkerAdmission,
  ): Promise<ConditionalBatchCondition | undefined> {
    const key = pairingKey(admission.installationId);
    const bytes = await storage.get(key);
    if (bytes === null) return undefined;
    const pairing = activePairing(bytes);
    return pairing?.generation === admission.generation && pairing.keyId === admission.keyId
      ? { key, expectedValue: bytes }
      : undefined;
  }

  /** Whether any pairing, ended or damaged ones included, has this identifier. */
  async function isPaired(workerId: string): Promise<boolean> {
    // Only an identifier of this form can have a row, so an ordinary program costs no read.
    if (installationOfQueue(personalQueue(workerId)) === undefined) return false;
    return (await storage.get(pairingKey(workerId.toLowerCase()))) !== null;
  }

  /** Asked before each claim and before each answer is accepted. An ordinary queue reads nothing. */
  const taskCommitGuard: TaskCommitGuard = async ({ principal, queue }) => {
    if (installationOfQueue(queue) === undefined) return { status: 'accepted' };
    const admission = ownerOf(principal, queue);
    const condition = admission === undefined ? undefined : await standing(admission);
    return condition === undefined
      ? { status: 'refused' }
      : { status: 'accepted', conditions: [condition] };
  };

  type Registration = Parameters<WorkerAdmissionPolicy>[0];

  /** On its own queue: itself, in its own deployment, with a build an operator can read. */
  async function mayRegisterAsItself(
    { principal, queue, workerId, manifest, transport }: Registration,
    installationId: string,
  ): Promise<boolean> {
    const { name: deployment, buildId, artifactDigest } = manifest.deployment;
    const admission = ownerOf(principal, queue);
    return (
      transport === 'websocket' &&
      admission !== undefined &&
      workerId === installationId &&
      deployment === personalDeployment(installationId) &&
      [buildId, artifactDigest].every((words) => workerText.safeParse(words).success) &&
      (await standing(admission)) !== undefined
    );
  }

  /** Everyone else has neither a paired Worker's identifier nor any deployment name of that form. */
  const mayRegisterElsewhere = async (request: Registration): Promise<boolean> =>
    installationOfDeployment(request.manifest.deployment.name) === undefined &&
    !namedAsWorker(request.principal) &&
    !(await isPaired(request.workerId));

  const workerAdmissionPolicy = async (request: Registration) => {
    const installationId = installationOfQueue(request.queue);
    let admitted = false;
    try {
      admitted = await (installationId === undefined
        ? mayRegisterElsewhere(request)
        : mayRegisterAsItself(request, installationId));
    } catch {
      // Storage did not answer. The program may try again.
    }
    return admitted
      ? ({ status: 'accepted' } as const)
      : ({ status: 'rejected', reason: 'This Worker cannot register here.' } as const);
  };

  return { taskCommitGuard, workerAdmissionPolicy };
}
