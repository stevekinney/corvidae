/**
 * COR-3185 — what happens to an occurrence of a schedule the execution engine runs, announced as a
 * Weft-backed Bureau announces it for one of its own: `schedule.attempted` and `schedule.skipped`
 * through the same fire events Weft's engine feeds, `schedule.missed` with its `missed-runs` tick,
 * a fire's `came-due` tick and `schedule.fired` audit entry, and `schedule.completed` or
 * `schedule.failed` when the fire's Run ends. The engine's Workers hand each notice here, each with
 * a key, and each is announced once under its key however often it is handed over.
 *
 * @module bureau-seams/engine-schedule-occurrences
 */

import {
  ScheduleAttemptedEvent,
  ScheduleCompletedEvent,
  ScheduleFailedEvent,
  ScheduleSkippedEvent,
  type ScheduleTick,
} from '@lostgradient/operative';

import { ScheduleMissedEvent } from '../events';
import { recordScheduleFired } from '../scheduled-fire-record';
import { sha256HexSync } from '@lostgradient/cryptography';

import { scheduleTickId, startScheduleTick } from '../schedule-tick';
import type { ScheduleOccurrenceRecord } from '../temporal/schedule-contract';
import type { AgentDefinitions } from '../agent-catalog';
import type { BureauCore } from './core';

/** The prefix of the key a notice is claimed under, so it is announced once. */
const NOTICE_CLAIM_PREFIX = 'bureau:engine-schedule-notice:';

/** The recorder the engine's Workers hand each occurrence notice to. */
export function createEngineScheduleOccurrences<D extends AgentDefinitions>(
  core: BureauCore<D>,
): (occurrence: ScheduleOccurrenceRecord) => Promise<void> {
  const { runtime, emitter, diagnose, constructedAtMilliseconds } = core;
  /** The notices claimed in this process, when the Bureau has no store to claim them in. */
  const claimed = new Set<string>();

  /** Whether this call is the first to claim the notice `key`. */
  async function claim(key: string): Promise<boolean> {
    const kv = runtime.kv;
    if (kv === undefined) {
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    }
    return kv.conditionalBatch(
      [{ key: `${NOTICE_CLAIM_PREFIX}${key}`, expectedValue: null }],
      [{ type: 'set', key: `${NOTICE_CLAIM_PREFIX}${key}`, value: '1' }],
    );
  }

  /** A schedule tick, as Weft's Bureau records one: best effort, never holding up the notice. */
  async function tick(scheduleId: string, made: ScheduleTick): Promise<void> {
    const engine = runtime.durable?.engine;
    if (engine === undefined) return;
    try {
      await startScheduleTick(
        engine,
        made,
        `schedule-tick:temporal:${sha256HexSync(scheduleTickId(made))}`,
      );
    } catch (error) {
      diagnose({
        level: 'warn',
        scope: 'schedules',
        message: `[bureau] Could not record the schedule tick of schedule "${scheduleId}":`,
        cause: error,
      });
    }
  }

  // A tick and an audit entry are written under IDs of their own, so each is written once however
  // often it is written; a live event has no ID, so only the first hand-over of its notice sends it.
  return async ({ scheduleId, principal, description, notice }) => {
    switch (notice.kind) {
      case 'attempted':
        if (!(await claim(notice.key))) return;
        runtime.scheduleFireEvents.dispatch(
          new ScheduleAttemptedEvent(scheduleId, notice.occurrence),
        );
        return;
      case 'skipped':
        if (!(await claim(notice.key))) return;
        runtime.scheduleFireEvents.dispatch(
          new ScheduleSkippedEvent(
            scheduleId,
            notice.policy,
            notice.occurrence,
            notice.blockingRunId,
          ),
        );
        return;
      case 'missed':
        if (await claim(notice.key)) {
          emitter.dispatch(
            new ScheduleMissedEvent(
              scheduleId,
              notice.count,
              notice.windowStart,
              notice.windowEnd,
              notice.reason,
            ),
          );
        }
        await tick(scheduleId, {
          event: 'missed-runs',
          scheduleId,
          scheduleName: description,
          missedRuns: notice.count,
          reason: notice.reason,
          since: notice.windowStart,
          until: notice.windowEnd,
          whileStopped: notice.windowStart < constructedAtMilliseconds,
        });
        return;
      case 'fired': {
        // A fire a person started now did not come due, so it records no tick.
        if (!notice.manual) {
          await tick(scheduleId, {
            event: 'came-due',
            scheduleId,
            scheduleName: description,
            fireRunId: notice.runId,
          });
        }
        const trail = core.auditTrailInstance;
        if (trail === undefined) return;
        try {
          await recordScheduleFired(trail, {
            runId: notice.runId,
            scheduleId,
            sessionId: notice.sessionId,
            agentName: notice.agentName,
            owner: principal,
            message: notice.message,
            ...(notice.manual ? { manual: true as const } : {}),
          });
        } catch (error) {
          diagnose({
            level: 'error',
            scope: 'audit-trail',
            message: `[bureau] Could not record schedule.fired for run "${notice.runId}":`,
            cause: error,
          });
        }
        return;
      }
      case 'ended':
        // A canceled fire announces nothing, as on Weft.
        if (notice.end === 'canceled' || !(await claim(notice.key))) return;
        if (notice.end === 'completed') {
          runtime.scheduleFireEvents.dispatch(new ScheduleCompletedEvent(scheduleId, notice.runId));
        } else {
          runtime.scheduleFireEvents.dispatch(new ScheduleFailedEvent(scheduleId, notice.runId));
        }
        return;
    }
  };
}
