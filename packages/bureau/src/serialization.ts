import type { RunState } from '@lostgradient/operative';
import { AgentRunError, finishReasonOfError, withoutBilling } from '@lostgradient/operative';
import { Conversation, currentConversationFromSnapshot } from 'conversationalist';

import { RunLaunchFailedError } from './run-launch-error';
import { safeStringify, serializeAgentRunErrorForBureau, toJsonSafe } from './serialization-json';
import { serializeLivenessSnapshot } from './serialization-liveness';
import type { BureauDiagnostic, DiagnosticSink } from './bureau-types/options';
import type { RunDetail, RunSummary } from './bureau-types/runs';

export function serializeUnknownError(error: unknown): string {
  // Its message is all there is to say, and the caller of a task reads it as it is.
  if (error instanceof RunLaunchFailedError) return error.message;

  if (error instanceof AgentRunError) {
    return serializeAgentRunErrorForBureau(error);
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (error === null || error === undefined) {
    return 'null';
  }

  return safeStringify(toJsonSafe(error));
}

// ── Diagnostics ──────────────────────────────────────────────────────

/**
 * Default diagnostic sink: writes to `console.error`/`console.warn`, exactly
 * matching bureau's pre-`onDiagnostic` console output — a two-argument call
 * (`message`, `cause`) when `cause` is present, a single-argument call
 * otherwise.
 */
function writeDiagnosticToConsole(diagnostic: BureauDiagnostic): void {
  const { level, message, cause } = diagnostic;
  if (cause !== undefined) {
    console[level](message, cause);
  } else {
    console[level](message);
  }
}

/**
 * Resolves a host-supplied {@link DiagnosticSink} into one that is always
 * safe to call: a throwing sink, or no sink at all, falls back to
 * {@link writeDiagnosticToConsole} so a diagnostic is never lost and a
 * misbehaving sink can never crash the runtime.
 */
export function resolveDiagnosticSink(onDiagnostic: DiagnosticSink | undefined): DiagnosticSink {
  if (!onDiagnostic) return writeDiagnosticToConsole;

  return (diagnostic) => {
    try {
      onDiagnostic(diagnostic);
    } catch {
      writeDiagnosticToConsole(diagnostic);
    }
  };
}

/**
 * Removes the `conversation` property from a record, returning a shallow copy
 * without it. Returns the original record when no `conversation` key is present.
 */
function stripConversation(record: object): object {
  if (!('conversation' in record)) return record;
  const { conversation: _, ...rest } = record;
  return rest;
}

/**
 * Drops a top-level `conversation` that is a live `Conversation` controller,
 * whatever the event type. Operative events such as `run.started` and
 * `step.started` carry the run's shared controller; walking it with
 * `toJsonSafe` serializes its internal transaction graph and bound methods,
 * which grows with the conversation on every event and is never transcript
 * data (that lives in `latestSnapshot`).
 */
function stripLiveConversation(record: object): object {
  return Reflect.get(record, 'conversation') instanceof Conversation
    ? stripConversation(record)
    : record;
}

function stripStepConversation(step: unknown): object {
  if (step === null || (typeof step !== 'object' && typeof step !== 'function')) {
    throw new TypeError('A run completion step must be an object');
  }
  // COR-1810: the step record is the effective context's home; a completion record repeats each
  // step (and its result's steps), so it would carry the record twice.
  const { effectiveContext: _effectiveContext, ...rest } = stripConversation(step) as {
    effectiveContext?: unknown;
  };
  return rest;
}

function projectRunCompletionRecord(record: object): Record<string, unknown> {
  const stripped = stripConversation(record);
  const projected: Record<string, unknown> = { ...stripped };

  if (Array.isArray(projected['steps'])) {
    projected['steps'] = projected['steps'].map(stripStepConversation);
  }

  if (projected['result'] && typeof projected['result'] === 'object') {
    projected['result'] = projectRunCompletionRecord(projected['result']);
  }

  return projected;
}

/**
 * Converts an `error` property inside a record to a JSON-safe string.
 * `Error` instances are replaced with their `message`; other non-string
 * values are passed through `safeStringify`. Returns the original record
 * unchanged when no `error` key is present.
 */
function serializeError(record: object): object {
  if (!('error' in record)) return record;

  const { error, ...rest } = record;

  const serialized = error !== undefined ? serializeUnknownError(error) : undefined;

  return { ...rest, error: serialized };
}

/**
 * Strips non-serializable properties (e.g. Conversation instances, Error
 * objects) from action detail objects before they are sent over WebSocket.
 *
 * For every event type, a top-level `conversation` holding a live
 * `Conversation` controller is dropped. For `step.completed` and
 * `run.aborted`, the top-level `conversation` field is stripped whatever it
 * holds.
 *
 * For `run.completed`, this strips the top-level `conversation` as well as
 * the nested `conversation` inside each element of the `steps` array
 * (each step is a `StepResult` which also holds a `Conversation` instance).
 *
 * For error events (`run.error`, `generate.error`, `generate.retry`), the
 * `error` property is serialized to a string so `Error` instances don't
 * collapse to `{}` under `JSON.stringify`.
 */
export function serializeActionDetail(eventType: string, detail: unknown): unknown {
  return withoutBillingDetail(eventType, projectActionDetail(eventType, detail));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The fields of an event, a result or a step that hold token counts or their accounting. */
const FIELDS_NAMING_BILLING = ['usage', 'stepUsage', 'totalUsage', 'accounting'] as const;

/**
 * COR-3643 — an event's detail, already JSON, without who its calls bill. An event is read by
 * whoever may read the run, and only a task's own `usage.billing` is served through the check on
 * who may be told of a plan. Only the places the loop writes it are touched: a tool's own data may
 * hold a field of the same name.
 */
function withoutBillingDetail(eventType: string, detail: unknown): unknown {
  if (!isRecord(detail)) return detail;
  const next = { ...detail };
  for (const field of FIELDS_NAMING_BILLING) {
    const value = next[field];
    if (!isRecord(value) || !('billing' in value)) continue;
    const { billing: _billing, runtime: _runtime, ...rest } = value;
    next[field] = rest;
  }
  if (eventType === 'generate.completed' && 'response' in next) {
    next['response'] = withoutBillingDetail('', next['response']);
  }
  if (eventType === 'run.completed') {
    if ('result' in next) next['result'] = withoutBillingDetail(eventType, next['result']);
    if (Array.isArray(next['steps'])) {
      next['steps'] = next['steps'].map((step) => withoutBillingDetail('', step));
    }
  }
  return next;
}

function projectActionDetail(eventType: string, detail: unknown): unknown {
  if (!detail || typeof detail !== 'object') return detail;

  const record = stripLiveConversation(detail);

  if (eventType === 'step.completed' || eventType === 'run.aborted') {
    return toJsonSafe(stripConversation(record));
  }

  if (eventType === 'run.completed') {
    return toJsonSafe(projectRunCompletionRecord(record));
  }

  if (eventType === 'run.error') {
    // COR-1627: the finish reason the failure ends the run with, carried on the event so a
    // reader that ends on `run.error` (a task's event stream) reports the real reason, and not
    // the `null` of a run that has not yet said how it finished. An error with no class to read
    // it from is a plain `error`, as `makeErrorResult` classifies it.
    const serialized = serializeError(record);
    return toJsonSafe(
      'error' in record && record.error !== undefined
        ? { ...serialized, finishReason: finishReasonOfError(record.error) }
        : serialized,
    );
  }

  if (eventType === 'generate.error' || eventType === 'generate.retry') {
    return toJsonSafe(serializeError(record));
  }

  return toJsonSafe(record);
}

/**
 * Best-effort agentName lookup for a run from its action log: the curated
 * `tool.*` bubble events (`ToolStartedBubbleEvent` et al.) stamp every action
 * with `{agentName, runId, step}`, so the first action carrying it tells us
 * the run's agent. `undefined` for a run with no tool activity yet.
 *
 * This is a fallback for runs whose deterministic `agentName` (resolved at
 * creation time from `CreateRunRequest.agentName`) is unavailable — namely a
 * run reattached after durable recovery, whose in-memory resolution was lost
 * to the process restart.
 */
export function findRunAgentName(runState: {
  actions: readonly { detail: unknown }[];
}): string | undefined {
  for (const action of runState.actions) {
    const detail = action.detail;
    if (
      detail !== null &&
      typeof detail === 'object' &&
      'agentName' in detail &&
      typeof detail.agentName === 'string'
    ) {
      return detail.agentName;
    }
  }
  return undefined;
}

/**
 * Run attribution resolved outside the operative store (AB-54 usage
 * analytics grouping): the agent and authenticated principal captured when
 * the task started. Both are `undefined` when unresolved. `agentName` stays
 * unresolved for a durably recovered run whose in-memory attribution was
 * lost to a process restart (`findRunAgentName`'s action-log heuristic is
 * the fallback). `principal` is rehydrated on recovery from the session's
 * persisted `lastRunOwningPrincipals` map when the run was dispatched with
 * one (AB-359); it stays `undefined` only when the run was never dispatched
 * with a principal in the first place, matching AB-313's fail-closed rule.
 *
 * `definitionRevision` (COR-2200) is the revision the agent's definition had when the run started,
 * for a run whose agent has one: the online scorer sampler records it with each score. It is not
 * serialized into a run summary.
 */
export interface RunAttribution {
  agentName?: string;
  principal?: string;
  definitionRevision?: number;
  /**
   * `chat` for a run started on a chat (`createRun`, and such a run recovered after a restart), the
   * only kind the scorer sampler can place today (COR-2203). A run started any other way leaves it
   * unset, and the sampler's `kinds` filter then excludes it.
   */
  kind?: 'chat';
}

/**
 * The attribution of a run started on a chat (COR-2200, COR-2203): its agent and owner, the kind
 * `chat`, and the revision of the agent's definition when it has one.
 */
export function chatRunAttribution(
  agentName: string,
  principal: string,
  sessionAgent: { readonly definitionRevision?: number | undefined } | undefined,
): RunAttribution {
  const definitionRevision = sessionAgent?.definitionRevision;
  return {
    agentName,
    principal,
    kind: 'chat',
    ...(definitionRevision === undefined ? {} : { definitionRevision }),
  };
}

/**
 * Maps a live RunState (which may contain non-serializable objects like
 * ActiveRun and Conversation) to a JSON-safe RunSummary DTO.
 *
 * `attribution` carries the agentName/principal resolved deterministically when
 * the task started (see {@link RunAttribution}); when omitted (or its
 * `agentName` is unset), `agentName` falls back to the {@link findRunAgentName}
 * heuristic scan of the run's own action log.
 */
export function serializeRunState(
  runState: RunState,
  sessionId?: string,
  attribution?: RunAttribution,
): RunSummary {
  return {
    id: runState.id,
    sessionId: sessionId ?? '',
    status: runState.status,
    steps: runState.steps.length,
    usage: { ...withoutBilling(runState.usage) },
    finishReason: runState.finishReason,
    error: runState.error !== undefined ? serializeUnknownError(runState.error) : undefined,
    actionCount: runState.actions.length,
    agentName: attribution?.agentName ?? findRunAgentName(runState),
    principal: attribution?.principal,
    startedAt: runState.actions[0]?.timestamp,
  };
}

function latestTranscript(runState: RunState): RunDetail['transcript'] {
  const latest = runState.snapshots.at(-1);
  return latest === undefined ? undefined : currentConversationFromSnapshot(latest);
}

export function serializeRunDetail(
  runState: RunState,
  sessionId?: string,
  attribution?: RunAttribution,
): RunDetail {
  return {
    ...serializeRunState(runState, sessionId, attribution),
    liveness: serializeLivenessSnapshot(runState.activeRun.snapshot()),
    events: runState.actions.map((action) => ({
      sequence: action.sequence,
      runId: action.runId,
      event: action.type,
      detail: serializeActionDetail(action.type, action.detail),
      timestamp: action.timestamp,
    })),
    stepDetails: runState.steps.map((step) => ({
      step: step.step,
      content: step.content,
      parts: step.parts,
      ...(step.messageId === undefined ? {} : { messageId: step.messageId }),
      final: step.final,
      usage: step.usage && withoutBilling(step.usage),
      toolCalls: step.toolCalls.map((toolCall) => ({
        id: toolCall.id,
        name: toolCall.name,
        arguments: toJsonSafe(toolCall.arguments),
      })),
      results: step.results.map((result) => ({
        toolName: result.toolName,
        result: toJsonSafe(result.result),
        error:
          result.error?.message ?? (typeof result.error === 'string' ? result.error : undefined),
      })),
    })),
    transcript: latestTranscript(runState),
  };
}
