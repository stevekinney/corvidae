/**
 * COR-3179: what lets a Temporal step run again without repeating a tool effect.
 *
 * A step attempt records the tool calls its generation asked for in the Worker's saved-result
 * store before any tool runs, once per Run and session step, and never overwrites the record. A
 * later attempt of the step must ask for the same calls, by position, tool name and canonical
 * arguments, and each of them must reach a repeat-safe tool, whose saved result then answers it
 * instead of a second effect.
 *
 * The keys and encodings below are persisted in a host's store, so they are versioned and change
 * only with a new version.
 *
 * @module step-calls
 */

import { sha256HexSync } from '@lostgradient/cryptography';
import { ApplicationFailure } from '@temporalio/client';
import type { AnyToolbox, ToolResultCache } from 'armorer';

import { canonicalJson } from '../canonical-json';

/** How long a saved tool result and a recorded call list are kept: well past a step's attempts. */
export const SAVED_RESULT_TTL_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The name the call-list record carries where a saved result carries its tool's. */
const CALL_LIST_RECORD_NAME = 'bureau-temporal/step-calls';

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
      const unsafe = calls.find((call) => !repeatSafe(toolbox, call.name));
      if (unsafe !== undefined) {
        return refuse(
          `The step may already have called "${unsafe.name}", which is not repeat-safe.`,
          STEP_FAILURES.notRepeatable,
        );
      }
    },
  };
}
