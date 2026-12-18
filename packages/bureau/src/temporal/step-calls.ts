/**
 * COR-3179: what lets a Temporal step run again without repeating a tool effect.
 *
 * A step attempt records the tool calls its generation asked for in the Worker's saved-result
 * store before any tool runs, once per Run and session step, and never overwrites the record. A
 * later attempt of the step must ask for the same calls, by position, tool name and canonical
 * arguments, and each of them must reach a repeat-safe tool, whose saved result then answers it
 * instead of a second effect. Before that, each attempt records itself, and a later attempt runs
 * only when every earlier one did, so an attempt on a Worker that guarded nothing is never followed
 * by one that runs a tool. A session taint a flagged memory recall raises in an attempt is recorded
 * too (COR-3181), since the recall quarantined the record and a later attempt cannot see it again.
 *
 * The keys and encodings below are persisted in a host's store, so they are versioned and change
 * only with a new version.
 *
 * @module step-calls
 */

import { sha256HexSync } from '@lostgradient/cryptography';
import {
  readSessionTaint,
  SESSION_TAINT_METADATA_KEY,
  type PersistedSessionTaint,
} from '@lostgradient/operative';
import { ApplicationFailure } from '@temporalio/client';
import type { AnyToolbox, ToolResultCache } from 'armorer';

import { canonicalJson } from '../canonical-json';
import { SAVED_RESULT_TTL_MILLISECONDS } from './contract';

/** The name the call-list record carries where a saved result carries its tool's. */
const CALL_LIST_RECORD_NAME = 'bureau-temporal/step-calls';

/** The name an attempt record carries where a saved result carries its tool's. */
const ATTEMPT_RECORD_NAME = 'bureau-temporal/step-attempt';

/** The name a step's taint record carries where a saved result carries its tool's. */
const TAINT_RECORD_NAME = 'bureau-temporal/step-taint';

/** The failure names a step that cannot run again fails with; none is retried. */
export const STEP_FAILURES = {
  /** A later attempt of a step whose earlier attempt may have run a tool that is not repeat-safe. */
  notRepeatable: 'BUREAU_STEP_NOT_REPEATABLE',
  /** A later attempt asked for different tool calls than the step recorded. */
  callsChanged: 'BUREAU_STEP_CALLS_CHANGED',
  /** A tool started in an earlier attempt and recorded no result, so its effect is unknown. */
  outcomeUnknown: 'BUREAU_STEP_TOOL_OUTCOME_UNKNOWN',
  /** The step's call list could not be recorded before its first tool effect. */
  callsUnrecorded: 'BUREAU_STEP_CALLS_UNRECORDED',
  /** The session taint a flagged recall raised could not be recorded, or read back. */
  taintUnrecorded: 'BUREAU_STEP_TAINT_UNRECORDED',
} as const;

/**
 * The tenant a step's saved results belong to: the Bureau's scope and the session's principal, so
 * a saved result never answers another principal's call.
 */
export function savedResultTenant(scope: string, principal: string): string {
  return canonicalJson(['bureau-temporal', 1, scope, principal]);
}

/** Where a step's call list is recorded: one record per Run and session step. */
export function callListKey(tenant: string, executionId: string, step: number): string {
  return canonicalJson([CALL_LIST_RECORD_NAME, 1, tenant, executionId, step]);
}

/** Where one attempt of a step records that it ran guarded: one record per Run, step and attempt. */
function attemptRecordKey(
  tenant: string,
  executionId: string,
  step: number,
  attempt: number,
): string {
  return canonicalJson([ATTEMPT_RECORD_NAME, 1, tenant, executionId, step, attempt]);
}

/** Where a step records the session taint an attempt raised: one record per Run and step. */
function taintRecordKey(tenant: string, executionId: string, step: number): string {
  return canonicalJson([TAINT_RECORD_NAME, 1, tenant, executionId, step]);
}

/** What {@link createStepTaintRecord} reads. */
export interface StepTaintRecordOptions {
  readonly store: ToolResultCache;
  readonly tenant: string;
  readonly executionId: string;
  readonly step: number;
  readonly now?: () => number;
}

/** The durable record of the session taint one step raised. */
export interface StepTaintRecord {
  /** The taint an earlier attempt of the step recorded, if any. */
  read(): Promise<PersistedSessionTaint | undefined>;
  /**
   * Records `taint` unless an earlier attempt recorded one, and returns the taint that holds: the
   * first one recorded, as the first taint a session stores holds on Weft.
   */
  write(taint: PersistedSessionTaint): Promise<PersistedSessionTaint>;
}

/**
 * The taint record of one step. It is a started entry claimed by compare-and-set, so the first
 * attempt's taint is never replaced, and it carries the taint as canonical JSON in `inputDigest`,
 * the free field every store keeps on a started entry. A record that cannot be written, read or
 * decoded fails the step: guardrails decide what an agent may do, so a step never runs on a taint it
 * cannot know.
 */
export function createStepTaintRecord({
  store,
  tenant,
  executionId,
  step,
  now = Date.now,
}: StepTaintRecordOptions): StepTaintRecord {
  const key = taintRecordKey(tenant, executionId, step);
  const unrecorded = (message: string) =>
    ApplicationFailure.nonRetryable(message, STEP_FAILURES.taintUnrecorded);
  const decode = (entry: Awaited<ReturnType<ToolResultCache['getState']>>) => {
    if (entry === undefined) return undefined;
    let taint: PersistedSessionTaint | undefined;
    try {
      taint =
        entry.status === 'started' &&
        entry.toolName === TAINT_RECORD_NAME &&
        entry.inputDigest !== undefined
          ? readSessionTaint({ [SESSION_TAINT_METADATA_KEY]: JSON.parse(entry.inputDigest) })
          : undefined;
    } catch {
      taint = undefined;
    }
    if (taint === undefined) throw unrecorded('The step’s recorded session taint is unreadable.');
    return taint;
  };
  return {
    async read() {
      let entry: Awaited<ReturnType<ToolResultCache['getState']>>;
      try {
        entry = await store.getState(key);
      } catch {
        throw unrecorded('The step could not read its recorded session taint.');
      }
      return decode(entry);
    },
    async write(taint) {
      let claim: Awaited<ReturnType<ToolResultCache['claimStarted']>>;
      try {
        claim = await store.claimStarted(
          key,
          {
            status: 'started',
            toolName: TAINT_RECORD_NAME,
            startedAt: now(),
            ttl: SAVED_RESULT_TTL_MILLISECONDS,
            inputDigest: canonicalJson(taint),
          },
          SAVED_RESULT_TTL_MILLISECONDS,
        );
      } catch {
        throw unrecorded('The step could not record the session taint a flagged recall raised.');
      }
      return claim.outcome === 'claimed' ? taint : (decode(claim.entry) ?? taint);
    },
  };
}

/** What {@link admitStepAttempt} reads. */
export interface StepAttemptOptions {
  readonly store: ToolResultCache;
  readonly tenant: string;
  readonly executionId: string;
  readonly step: number;
  /** Temporal's attempt number, from 1. */
  readonly attempt: number;
  readonly now?: () => number;
}

/**
 * Admits one attempt of a step before it generates or runs anything. Every earlier attempt of the
 * step must have recorded that it ran guarded, which it does here before any tool effect: an
 * attempt that left no record ran on a Worker given no saved-result store, or on one from before
 * step retries, so nothing shows which tools it ran, and this attempt fails without running any.
 * Then this attempt records itself, so a later attempt can rely on it.
 */
export async function admitStepAttempt({
  store,
  tenant,
  executionId,
  step,
  attempt,
  now = Date.now,
}: StepAttemptOptions): Promise<void> {
  const unrecorded = () =>
    ApplicationFailure.nonRetryable(
      'The step could not record its attempt before running it.',
      STEP_FAILURES.callsUnrecorded,
    );
  for (let earlier = 1; earlier < attempt; earlier += 1) {
    let recorded: Awaited<ReturnType<ToolResultCache['getState']>>;
    try {
      recorded = await store.getState(attemptRecordKey(tenant, executionId, step, earlier));
    } catch {
      throw unrecorded();
    }
    if (recorded?.toolName !== ATTEMPT_RECORD_NAME) {
      throw ApplicationFailure.nonRetryable(
        `Attempt ${earlier} of the step recorded nothing of the tools it ran, so it may have run one.`,
        STEP_FAILURES.notRepeatable,
      );
    }
  }
  try {
    await store.claimStarted(
      attemptRecordKey(tenant, executionId, step, attempt),
      {
        status: 'started',
        toolName: ATTEMPT_RECORD_NAME,
        startedAt: now(),
        ttl: SAVED_RESULT_TTL_MILLISECONDS,
        attemptId: `${executionId}/${step}/${attempt}`,
      },
      SAVED_RESULT_TTL_MILLISECONDS,
    );
  } catch {
    throw unrecorded();
  }
}

/** A call as its generation asked for it. */
interface AskedCall {
  readonly name: string;
  readonly arguments?: unknown;
}

/** The digest of a call list: each call's position, tool name and canonical arguments. */
function callListDigest(calls: readonly AskedCall[]): string {
  return sha256HexSync(
    canonicalJson({ version: 1, calls: calls.map((call) => [call.name, call.arguments ?? {}]) }),
  );
}

/** Whether a call reaches a repeat-safe tool: one with its own `idempotencyKey`. */
function repeatSafe(toolbox: AnyToolbox | undefined, name: string): boolean {
  const tool = toolbox?.getTool(name);
  return typeof (tool as { idempotencyKey?: unknown } | undefined)?.idempotencyKey === 'function';
}

/** What {@link createCallListGuard} reads. */
export interface CallListGuardOptions {
  readonly store: ToolResultCache;
  readonly key: string;
  /** Unique to this attempt, as the record's fencing token. */
  readonly attemptId: string;
  /** The step's toolbox before Bureau wraps it, which decides what is repeat-safe. */
  readonly toolbox: AnyToolbox | undefined;
  /**
   * The asks an earlier attempt recorded (COR-3182): a call it held for approval did not run, so
   * a later attempt may make it again, and is answered with that ask.
   */
  readonly asked?: (call: AskedCall, occurrence: number) => Promise<boolean>;
  readonly now?: () => number;
}

/** The guard an attempt passes its generation's calls through before any tool runs. */
export interface CallListGuard {
  /**
   * Records the calls, or checks them against the step's record. Throws when the attempt must not
   * run them; {@link CallListGuard.failure} then holds the step's failure.
   */
  admit(calls: readonly AskedCall[]): Promise<void>;
  /** The non-retryable failure the step ends with, once {@link CallListGuard.admit} refused. */
  readonly failure: ApplicationFailure | undefined;
}

/**
 * The call-list guard of one step attempt. The record is a started entry claimed by compare-and-set,
 * so it is durable before the first tool effect and a later attempt can never replace it.
 */
export function createCallListGuard({
  store,
  key,
  attemptId,
  toolbox,
  asked,
  now = Date.now,
}: CallListGuardOptions): CallListGuard {
  let failure: ApplicationFailure | undefined;
  const refuse = (message: string, type: string): never => {
    failure ??= ApplicationFailure.nonRetryable(message, type);
    throw failure;
  };
  return {
    get failure() {
      return failure;
    },
    async admit(calls) {
      if (failure !== undefined) throw failure;
      const inputDigest = callListDigest(calls);
      let claim: Awaited<ReturnType<ToolResultCache['claimStarted']>>;
      try {
        claim = await store.claimStarted(
          key,
          {
            status: 'started',
            toolName: CALL_LIST_RECORD_NAME,
            startedAt: now(),
            ttl: SAVED_RESULT_TTL_MILLISECONDS,
            attemptId,
            inputDigest,
          },
          SAVED_RESULT_TTL_MILLISECONDS,
        );
      } catch {
        return refuse(
          'The step could not record its tool calls before running them.',
          STEP_FAILURES.callsUnrecorded,
        );
      }
      if (claim.outcome === 'claimed') return;
      const recorded = claim.entry;
      if (
        recorded.status !== 'started' ||
        recorded.toolName !== CALL_LIST_RECORD_NAME ||
        recorded.inputDigest !== inputDigest
      ) {
        return refuse(
          'A later attempt of the step asked for different tool calls than the step recorded.',
          STEP_FAILURES.callsChanged,
        );
      }
      const occurrences = new Map<string, number>();
      for (const call of calls) {
        const digest = canonicalJson([
          toolbox?.getTool(call.name)?.id ?? call.name,
          call.arguments ?? {},
        ]);
        const occurrence = occurrences.get(digest) ?? 0;
        occurrences.set(digest, occurrence + 1);
        if (repeatSafe(toolbox, call.name)) continue;
        let held = false;
        try {
          held = (await asked?.(call, occurrence)) === true;
        } catch {
          return refuse(
            'The step could not read the approvals an earlier attempt asked for.',
            STEP_FAILURES.callsUnrecorded,
          );
        }
        if (!held) {
          return refuse(
            `The step may already have called "${call.name}", which is not repeat-safe.`,
            STEP_FAILURES.notRepeatable,
          );
        }
      }
    },
  };
}
