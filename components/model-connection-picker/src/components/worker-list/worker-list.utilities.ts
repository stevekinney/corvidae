import type { StatusDotStatus } from '@lostgradient/cinder';

import type { WorkerListCopy, WorkerPresentation, WorkerStatus } from './worker-list.types.ts';

const statuses: ReadonlySet<unknown> = new Set<WorkerStatus>([
  'connected',
  'draining',
  'offline',
  'revoked',
  'stale',
  'unknown',
]);

/** Directional marks, overrides and isolates, which reorder the text around them. */
const directionalControls = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Text for a place that cannot isolate direction, such as `aria-label` or `title`. Anything that
 * is not text reads as empty.
 */
export function plainText(value: unknown): string {
  return typeof value === 'string' ? value.replace(directionalControls, '').trim() : '';
}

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

/** Characters that draw nothing: default-ignorable, format and control characters. */
const invisible = /[\p{Default_Ignorable_Code_Point}\p{Cf}]|(?!\s)\p{Cc}/gu;

/** Whether a name holds something a person cannot see, so it may not be the name it looks like. */
export function hidesCharacters(name: unknown): boolean {
  return typeof name === 'string' && name.search(invisible) !== -1;
}

/**
 * What two names share when they look the same: compatibility forms, case, spacing and invisible
 * characters aside. Letters from different alphabets that look alike are still different.
 */
export function nameKey(name: unknown): string {
  if (typeof name !== 'string') return '';
  // Upper then lower is the closest the platform comes to case folding.
  return name
    .replace(invisible, '')
    .normalize('NFKC')
    .toUpperCase()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** `entries` without the holes a host's list may have. */
export function present<Entry>(entries: readonly Entry[]): Entry[] {
  return entries.filter((entry) => typeof entry === 'object' && entry !== null);
}

/** `value` when a date can hold it, otherwise `undefined`. */
export function instant(value: unknown): number | undefined {
  return typeof value === 'number' && !Number.isNaN(new Date(value).getTime()) ? value : undefined;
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
