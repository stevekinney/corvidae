/**
 * What the "Paired Workers" section asks the host (COR-3264), and how it draws what it is told.
 *
 * None of these calls goes through the query cache. A pairing code is a one-time secret, and a
 * mutation's variables, its result and its error toast would each keep or show one; and the page
 * has to know which `list` was asked for after which answer, which a shared cache entry hides.
 */
import { jsonRpcHttpEndpoint } from '@lostgradient/backchannel/client';
import type {
  WorkerAction,
  WorkerListCopy,
  WorkerPresentation,
} from '@lostgradient/execution-controls/workers';
import { HttpClientError } from '@lostgradient/weft/client';
import { z } from 'zod';

import { postBureauCall } from '~/src/lib/bureau-transport.ts';
import { installationOfDeployment } from '~/src/lib/personal-queue.ts';
import { PAIRED_WORKER_COPY, WORKER_COMMAND } from './worker-copy.ts';

/** The time the section goes by, which a test stands in for. */
export type PairingClock = {
  /** Epoch milliseconds. */
  now(): number;
  /** Runs `run` once after `milliseconds`, unless the function it answers is called first. */
  after(milliseconds: number, run: () => void): () => void;
};

/** The browser's own clock. */
export const browserClock: PairingClock = {
  now: () => Date.now(),
  after(milliseconds, run) {
    // poll-reason: fallback
    const timer = setTimeout(run, milliseconds);
    return () => clearTimeout(timer);
  },
};

/** How often a waiting code, and then the Worker that used it, is asked about. */
export const PAIRING_POLL_MILLISECONDS = 2_000;
/** How often the list is read while nothing else asks for it. */
export const LIST_POLL_MILLISECONDS = 30_000;
/** What the section has to show: nothing yet, nobody paired and nothing to say of it, or something. */
export type PairedStanding = 'reading' | 'none' | 'something';

/** How long a call may take before it counts as no answer. */
const ANSWER_LIMIT_MILLISECONDS = 10_000;
/** When a code starts to say that it is about to expire. */
export const EXPIRING_MILLISECONDS = 60_000;

const enrolledWorkerSchema = z.object({
  installationId: z.string().min(1),
  label: z.string(),
  state: z.enum(['confirmed', 'active', 'expired', 'revoked']),
  generation: z.number(),
  /** Whether a Worker that has access is connected now (COR-3273). No other has one. */
  presence: z
    .object({
      state: z.enum(['connected', 'draining', 'offline']),
      lastSeenAt: z.number().optional(),
      connections: z.array(
        z.object({ provider: z.string(), billing: z.string(), models: z.array(z.string()) }),
      ),
    })
    .optional(),
});
const pairingCodeSchema = z.object({
  code: z.string().min(1),
  codeId: z.string().min(1),
  expiresAt: z.number(),
  scopeId: z.string().min(1),
  origin: z.string().min(1),
});
const codeStandingSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('unused') }),
  z.object({ state: z.literal('used'), installationId: z.string().min(1).optional() }),
  z.object({ state: z.literal('expired') }),
]);

/** A Worker that paired, as the host's record of it says. */
export type EnrolledWorker = z.infer<typeof enrolledWorkerSchema>;
/** A new code, in the one answer that carries it. */
export type PairingCode = z.infer<typeof pairingCodeSchema>;

const endpoint = jsonRpcHttpEndpoint('');

function ask(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
  return postBureauCall(endpoint, method, params, signal === undefined ? {} : { signal });
}

/** Every Worker that ever paired, whoever issued its code. */
export async function listEnrolledWorkers(
  signal?: AbortSignal,
): Promise<readonly EnrolledWorker[]> {
  const answer = await ask('interborough.workers.list', {}, signal);
  return z.object({ workers: z.array(enrolledWorkerSchema) }).parse(answer).workers;
}

/** Issues a code for a Worker to be called `label`. */
export async function createPairingCode(label: string): Promise<PairingCode> {
  return pairingCodeSchema.parse(await ask('interborough.workers.pairing.create', { label }));
}

/** Whether a code was used, and by which installation. */
export async function readPairingCode(
  codeId: string,
  signal?: AbortSignal,
): Promise<z.infer<typeof codeStandingSchema>> {
  return codeStandingSchema.parse(
    await ask('interborough.workers.pairing.get', { codeId }, signal),
  );
}

/** Takes back an unused code. */
export async function cancelPairingCode(codeId: string, signal?: AbortSignal): Promise<void> {
  await ask('interborough.workers.pairing.cancel', { codeId }, signal);
}

/** Ends an installation's access. */
export async function revokeWorker(installationId: string, signal?: AbortSignal): Promise<void> {
  await ask('interborough.workers.revoke', { installationId }, signal);
}

/** Makes `call`, and aborts it when `clock` says it has had long enough, which is no answer. */
export async function withinLimit<T>(
  clock: PairingClock,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const stop = clock.after(ANSWER_LIMIT_MILLISECONDS, () => controller.abort());
  try {
    return await call(controller.signal);
  } finally {
    stop();
  }
}

/** The `reason` a `Conflict` gives. */
function conflictReason(error: unknown): unknown {
  return error instanceof HttpClientError && error.status === 409
    ? error.data?.['reason']
    : undefined;
}

/** Whether the host refused the caller. */
export function isForbidden(error: unknown): boolean {
  return error instanceof HttpClientError && error.status === 403;
}

/** Whether the host knows no such code. */
export function isNotFound(error: unknown): boolean {
  return error instanceof HttpClientError && error.status === 404;
}

/** Whether this host offers no pairing at all. */
export function isPairingUnavailable(error: unknown): boolean {
  return conflictReason(error) === 'pairing-unavailable';
}

/**
 * What a `cancel` left behind: the code is `gone` when it was removed, had expired or is not known;
 * `used` when a Worker got there first; and `unknown` when nothing the page understands came back.
 */
export async function cancelOutcome(
  clock: PairingClock,
  codeId: string,
): Promise<'gone' | 'used' | 'unknown'> {
  try {
    await withinLimit(clock, (signal) => cancelPairingCode(codeId, signal));
    return 'gone';
  } catch (error) {
    const reason = conflictReason(error);
    if (isNotFound(error) || reason === 'code-expired') return 'gone';
    return reason === 'code-used' ? 'used' : 'unknown';
  }
}

/** The command that pairs, with every answer it would otherwise stop to ask for but the code. */
export function pairCommand({ origin, scopeId }: Pick<PairingCode, 'origin' | 'scopeId'>): string {
  return `${WORKER_COMMAND} pair --origin ${origin} --scope ${scopeId} --yes`;
}

/** What a person types to confirm a removal, because two Workers can share a name. */
export function confirmationText(installationId: string): string {
  return installationId.slice(0, 8);
}

/** The actions a row offers. */
export const REMOVE_ACCESS_ACTION = 'remove-access';
export const OPEN_DEPLOYMENT_ACTION = 'open-deployment';

/**
 * The words of the shared list that this section says its own way. The list draws no time a row
 * leaves out here, so a Worker never seen is given one that is not a time, and this is its text.
 */
export const pairedListCopy: Partial<WorkerListCopy> = {
  emptyTitle: PAIRED_WORKER_COPY.emptyTitle,
  unknownLastSeen: PAIRED_WORKER_COPY.neverConnected,
};

const order = { active: 0, confirmed: 1, expired: 2, revoked: 3 } as const;
const tone = {
  active: 'neutral',
  confirmed: 'pending',
  expired: 'warning',
  revoked: 'neutral',
} as const;

/**
 * The rows, working ones first. `removeAccess` is the action each Worker that still has access
 * offers, and `openDeployment` the one of each that waits for an operator; a row offers neither that
 * isn't given. A row leaves out where the Worker is, which is said once above the list, and says
 * when it was last seen only of one that has access and isn't connected.
 */
export function pairedWorkerRows(
  workers: readonly EnrolledWorker[],
  removeAccess: WorkerAction | undefined,
  openDeployment?: WorkerAction,
): WorkerPresentation[] {
  const actionsOf = ({ state, presence }: EnrolledWorker): WorkerAction[] => [
    ...(openDeployment !== undefined && state === 'active' && presence?.state === 'draining'
      ? [openDeployment]
      : []),
    ...(removeAccess !== undefined && state !== 'revoked' ? [removeAccess] : []),
  ];
  return workers
    .toSorted(
      (one, other) =>
        order[one.state] - order[other.state] ||
        one.label.localeCompare(other.label, 'en', { numeric: true }) ||
        one.installationId.localeCompare(other.installationId),
    )
    .map((worker) => ({
      id: worker.installationId,
      name: worker.label,
      ...rowStanding(worker),
      actions: actionsOf(worker),
    }));
}

/** What a row says of its Worker: whether it is connected when it has access, or its pairing. */
function rowStanding({
  state,
  presence,
}: EnrolledWorker): Pick<WorkerPresentation, 'status' | 'standing' | 'eligibility' | 'lastSeenAt'> {
  if (state === 'active' && presence !== undefined && presence.state !== 'offline') {
    const reason =
      presence.state === 'draining' ? PAIRED_WORKER_COPY.draining : modelsOf(presence.connections);
    return {
      status: presence.state,
      ...(reason === '' ? {} : { eligibility: { kind: 'ineligible', reason } }),
    };
  }
  const words = PAIRED_WORKER_COPY.row[state];
  return {
    status: state === 'revoked' ? 'revoked' : 'offline',
    standing: { label: words.label, tone: tone[state] },
    ...('reason' in words ? { eligibility: { kind: 'ineligible', reason: words.reason } } : {}),
    // Not a time, which the list says in the words of `pairedListCopy`.
    ...(state === 'active' ? { lastSeenAt: presence?.lastSeenAt ?? Number.NaN } : {}),
  };
}

/** Whether a Worker that has access isn't connected, so there is one to start. */
export function anyOffline(workers: readonly EnrolledWorker[]): boolean {
  return workers.some(
    ({ state, presence }) =>
      state === 'active' && (presence === undefined || presence.state === 'offline'),
  );
}

/**
 * Whether a paired Worker may have left a deployment behind: it has connected, or its access is gone,
 * after which nothing in its record says whether it ever did. Weft's own list can't answer this,
 * because a server that restarts forgets its sessions and keeps their deployments.
 */
export function anyDeployed(workers: readonly EnrolledWorker[]): boolean {
  return workers.some(
    ({ state, presence }) =>
      state === 'revoked' ||
      (presence !== undefined &&
        (presence.state !== 'offline' || presence.lastSeenAt !== undefined)),
  );
}

/**
 * Whose deployment this is, by the pairing records: the Worker's name, blank when there is none to
 * show, and whether it is still paired. `undefined` for a deployment that is no paired Worker's own,
 * and until the records are read.
 */
export function deploymentOwner(
  deploymentName: string,
  workers: readonly EnrolledWorker[] | undefined,
): { readonly name: string; readonly standing: string } | undefined {
  const installationId = installationOfDeployment(deploymentName);
  if (installationId === undefined || workers === undefined) return undefined;
  const words = PAIRED_WORKER_COPY.deployment;
  const owner = workers.find((worker) => worker.installationId === installationId);
  return {
    name: owner?.label.trim() ?? '',
    standing: owner === undefined || owner.state === 'revoked' ? words.removed : words.paired,
  };
}

const list = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

/** The models a Worker said it may call, by who pays for them. Blank when it said none. */
function modelsOf(connections: NonNullable<EnrolledWorker['presence']>['connections']): string {
  return list.format(
    connections
      .filter(({ models }) => models.length > 0)
      .map(({ models, provider, billing }) =>
        PAIRED_WORKER_COPY.models(list.format(models), provider, billing),
      ),
  );
}
