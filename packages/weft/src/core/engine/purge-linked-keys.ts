import type { Storage as WeftStorage } from '@lostgradient/storage';
import { KEYS } from '../../storage/keys.ts';
import { decodeScheduleRunMetadata } from './schedule-run-metadata.ts';

/** The run's link to the schedule that started it, and its place in that schedule's history. */
export async function addScheduleRunHistoryDeleteKeys(
  storage: WeftStorage,
  deleteKeys: Set<string>,
  workflowId: string,
): Promise<void> {
  const linkKey = KEYS.scheduleRunLink(workflowId);
  const linkBytes = await storage.get(linkKey);
  deleteKeys.add(linkKey);
  if (linkBytes === null) return;

  const metadata = decodeScheduleRunMetadata(linkBytes);
  if (metadata !== null) {
    deleteKeys.add(KEYS.scheduleRunBySchedule(metadata.id, workflowId));
  }
}

/** Every fleet event linked to `workflowId`, and its index entry, added to `deleteKeys`. */
export async function addWorkflowLinkedFleetEventDeleteKeys(
  storage: WeftStorage,
  deleteKeys: Set<string>,
  workflowId: string,
): Promise<void> {
  const prefix = KEYS.fleetEventByWorkflowPrefix(workflowId);
  for await (const [key] of storage.scan(prefix)) {
    deleteKeys.add(key);
    const sequence = parseFleetEventSequenceFromWorkflowIndexKey(prefix, key);
    if (sequence !== null) deleteKeys.add(KEYS.fleetEvent(sequence));
  }
}

function parseFleetEventSequenceFromWorkflowIndexKey(prefix: string, key: string): number | null {
  if (!key.startsWith(prefix)) return null;
  const rawSequence = key.slice(prefix.length);
  if (!/^\d+$/.test(rawSequence)) return null;
  const sequence = Number(rawSequence);
  return Number.isSafeInteger(sequence) ? sequence : null;
}
