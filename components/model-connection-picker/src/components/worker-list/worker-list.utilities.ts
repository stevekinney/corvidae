import type { StatusDotStatus } from '@lostgradient/cinder';

import type { WorkerListCopy, WorkerPresentation, WorkerStatus } from './worker-list.types.ts';

/** Whether new work may go to `worker`. Only a connected Worker the host calls eligible. */
export function canTakeNewWork(worker: WorkerPresentation): boolean {
  return worker.status === 'connected' && worker.eligibility.kind === 'eligible';
}

/** Whether the viewer may change anything about `worker`. A revoked Worker is past changing. */
export function acceptsChanges(worker: WorkerPresentation): boolean {
  return worker.readOnly !== true && worker.status !== 'revoked';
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

export const defaultWorkerListCopy: WorkerListCopy = {
  statusLabel: (status) => {
    switch (status) {
      case 'connected':
        return 'Connected';
      case 'draining':
        return 'Draining';
      case 'offline':
        return 'Offline';
      case 'revoked':
        return 'Revoked';
      case 'stale':
        return 'Stale';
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
        return 'Execution location unknown';
    }
  },
  statusReason: (status) => {
    switch (status) {
      case 'draining':
        return 'It is finishing the work it has.';
      case 'offline':
        return 'It is not connected.';
      case 'revoked':
        return 'Its access was removed.';
      case 'stale':
        return 'It has not been heard from recently.';
      default:
        return 'Its state is not known.';
    }
  },
  lastSeen: 'Last seen',
  neverSeen: 'Last seen time unknown',
  capabilities: 'Capabilities',
  unknownCapabilities: 'Capabilities unknown',
  noCapabilities: 'No capabilities',
  available: 'Available for new work',
  unavailable: 'Not available for new work',
  chosen: 'Chosen for new work',
  choose: 'Use for new work',
  alreadyChosen: 'This Worker is already chosen for new work.',
  readOnly: 'Read only',
  empty: 'No Workers are listed.',
};
