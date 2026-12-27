/**
 * COR-3643 — who the child agents of each run in this process bill. A parent's own accounting never
 * counts a child's calls, so a child's dispatcher (Operative's subagent tools, the child topology, a
 * Codex delegation) reports here, and the parent's task record is written from it. In memory: what a
 * restart loses is already on the parent's record, which the next process's writes carry forward.
 */
import {
  type BillingSource,
  type ChildBilling,
  type ChildBillingObserver,
  createChildBilling,
} from '@lostgradient/operative';

/** Told that a child of `parentRunId` started, or, with who it `billed`, that it finished. */
export type ChildBillingListener = (
  parentRunId: string,
  childRunId: string,
  billed?: readonly BillingSource[],
) => void;

export interface ChildBillingLedger extends ChildBillingObserver {
  /** Who a run's children bill, a child still running counting as `unknown`; empty with none. */
  billingOf(runId: string): readonly BillingSource[];
  /** Sets the one listener told which run's children changed. */
  onChange(listener: ChildBillingListener): void;
  /** Drops an ended run. A child that finishes later changes nothing. */
  forget(runId: string): void;
  /** Drops an ended run whose approved call dispatched a child, once none of those is running. */
  forgetWhenIdle(runId: string): void;
}

export function createChildBillingLedger(): ChildBillingLedger {
  const runs = new Map<string, ChildBilling>();
  /**
   * The parent of each child that has not reported back. A child's own children are read by that
   * report, so they are not forgotten before it.
   */
  const pending = new Map<string, string>();
  let changed: ChildBillingListener = () => undefined;
  const billingOf = (runId: string): readonly BillingSource[] => runs.get(runId)?.billing() ?? [];
  const forget = (runId: string): void => {
    if (!pending.has(runId)) runs.delete(runId);
  };
  return {
    billingOf,
    onChange(listener) {
      changed = listener;
    },
    started(parentRunId, childRunId) {
      const children = runs.get(parentRunId) ?? createChildBilling();
      runs.set(parentRunId, children);
      pending.set(childRunId, parentRunId);
      children.started(parentRunId, childRunId);
      changed(parentRunId, childRunId);
    },
    settled(parentRunId, childRunId, billing) {
      // A child that is itself a parent bills for its own children too.
      const whole = [...billing, ...billingOf(childRunId)];
      pending.delete(childRunId);
      runs.delete(childRunId);
      const children = runs.get(parentRunId);
      if (children === undefined) return;
      children.settled(parentRunId, childRunId, whole);
      changed(parentRunId, childRunId, whole);
    },
    forget,
    forgetWhenIdle(runId) {
      if (![...pending.values()].includes(runId)) forget(runId);
    },
  };
}
