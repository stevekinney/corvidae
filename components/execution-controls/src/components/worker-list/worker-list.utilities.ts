import type { StatusDotStatus } from '@lostgradient/cinder';

import { plainText } from '../../utilities/display-values.ts';
import type { WorkerListCopy, WorkerPresentation, WorkerStatus } from './worker-list.types.ts';

const statuses: ReadonlySet<unknown> = new Set<WorkerStatus>([
  'connected',
  'draining',
  'offline',
  'revoked',
  'stale',
  'unknown',
]);

/** The status the list acts on: one it does not recognize is `unknown`. */
export function statusOf(worker: WorkerPresentation): WorkerStatus {
  return statuses.has(worker.status) ? worker.status : 'unknown';
}

/** Whether new work may go to `worker`. Only a connected Worker the host calls eligible. */
export function canTakeNewWork(worker: WorkerPresentation): boolean {
  return statusOf(worker) === 'connected' && worker.eligibility?.kind === 'eligible';
}

/** Whether the viewer may change anything about `worker`. A revoked Worker is past changing. */
export function acceptsChanges(worker: WorkerPresentation): boolean {
  return worker.readOnly !== true && statusOf(worker) !== 'revoked';
}

export function statusTone(status: WorkerStatus): StatusDotStatus {
  switch (status) {
    case 'connected':
      return 'success';
    case 'draining':
      return 'neutral';
    case 'revoked':
      return 'danger';
    case 'unknown':
      return 'pending';
    default:
      return 'warning';
  }
}

const tones: Record<StatusDotStatus, true> = {
  online: true,
  offline: true,
  warning: true,
  danger: true,
  info: true,
  pending: true,
  neutral: true,
  success: true,
  accent: true,
};

/**
 * The word and dot tone a row shows: the host's `standing` when both can be drawn, otherwise what
 * the status says. Nothing the list does reads this.
 */
export function standingOf(
  worker: WorkerPresentation,
  statusLabel: WorkerListCopy['statusLabel'],
): { label: string; tone: StatusDotStatus } {
  const label = plainText(worker.standing?.label);
  const tone = worker.standing?.tone;
  if (label !== '' && tone !== undefined && Object.hasOwn(tones, tone)) return { label, tone };
  const status = statusOf(worker);
  return { label: statusLabel(status), tone: statusTone(status) };
}

export const defaultWorkerListCopy: WorkerListCopy = {
  statusLabel: (status) => {
    switch (status) {
      case 'connected':
        return 'Connected';
      case 'draining':
        return 'Draining';
      case 'offline':
        return 'Disconnected';
      case 'revoked':
        return 'Access removed';
      case 'stale':
        return 'No recent signal';
      default:
        return 'Status unknown';
    }
  },
  locationLabel: (kind) => {
    switch (kind) {
      case 'this-computer':
        return 'Runs on this computer';
      case 'own-server':
        return 'Runs on your server';
      case 'hosted':
        return 'Runs in the hosted service';
      default:
        return 'Location unknown';
    }
  },
  lastSeen: 'Last seen',
  neverSeen: 'Never seen',
  unknownLastSeen: 'Last seen time unknown',
  capabilities: 'Capabilities',
  unknownCapabilities: 'Capabilities unknown',
  noCapabilities: 'No capabilities',
  available: 'Available for new work',
  unavailable: 'Not available for new work',
  draining: 'Finishing its current work',
  choose: 'Use for new work',
  chosen: 'Chosen',
  actionUnavailable: 'Not available right now',
  readOnly: 'Read only',
  emptyTitle: 'No workers connected',
};
