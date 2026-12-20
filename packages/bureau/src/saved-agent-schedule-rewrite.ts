/** Revision-fenced schedule rewrites for a saved-agent identifier cutover. */

import type { BureauSchedules } from './bureau-types/schedules.ts';

const PAGE_SIZE = 100;

interface SavedAgentRenameSchedules {
  readonly list: BureauSchedules['list'];
  readonly agentName: BureauSchedules['agentName'];
  /** Internal cutover capability; the public schedule facade cannot retain a mismatched chat. */
  readonly rewriteRenamedAgentSchedule: (
    scheduleId: string,
    update: Parameters<BureauSchedules['update']>[1],
    expectedRevision: number,
  ) => Promise<true | undefined>;
}

export function specOf(schedule: {
  readonly cronExpression?: string;
  readonly intervalMs?: number;
}): string {
  if (schedule.cronExpression !== undefined) return schedule.cronExpression;
  if (schedule.intervalMs !== undefined) return `${String(schedule.intervalMs)}ms`;
  throw new Error('A durable schedule has neither a cron expression nor an interval.');
}

/**
 * Rewrites every schedule that still runs `from`. Each update is fenced by
 * the revision listed with it, so a concurrent schedule edit is never lost.
 */
export async function rewriteSavedAgentScheduleReferences(
  schedules: SavedAgentRenameSchedules,
  from: string,
  to: string,
): Promise<void> {
  for (let offset = 0; ;) {
    const page = await schedules.list({ limit: PAGE_SIZE, offset });
    if (page === undefined || page.items.length === 0) return;
    for (const schedule of page.items) {
      if ((await schedules.agentName(schedule.id)) !== from) continue;
      await schedules.rewriteRenamedAgentSchedule(
        schedule.id,
        { spec: specOf(schedule), agentName: to },
        schedule.revision,
      );
    }
    offset += page.items.length;
    if (offset >= page.total) return;
  }
}
