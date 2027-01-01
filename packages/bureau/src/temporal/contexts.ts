import { createHash } from 'node:crypto';

import {
  appendConversationMessages,
  historyThroughMessage,
  SESSION_ARCHIVED_AT_METADATA_KEY,
  SESSION_FORKED_FROM_MESSAGE_METADATA_KEY,
  SESSION_OWNER_METADATA_KEY,
  SESSION_PARENT_METADATA_KEY,
  SESSION_TITLE_METADATA_KEY,
  SESSION_TITLE_OVERRIDE_LIMIT,
  sessionArchivedAtOf,
  sessionOriginOf,
  summarizeSession,
  type AgentSession,
  type CleanupAcknowledgement,
  type RunRef,
  type SessionListOptions,
  type SessionSummary,
} from '@lostgradient/operative';
import {
  WorkflowExecutionAlreadyStartedError,
  WorkflowFailedError,
  WorkflowNotFoundError,
  type Client,
  type WorkflowExecutionDescription,
  type WorkflowExecutionInfo as NativeExecutionInfo,
} from '@temporalio/client';
import { Conversation, isConversationHistory, type ConversationHistory } from 'conversationalist';
import { z } from 'zod';

import {
  BureauError,
  ContextArchivedError,
  ContextBusyError,
  ContextDeletedError,
  ContextNotArchivableError,
  toBadRequest,
} from '../bureau-errors';
import type { ContextArchiveOutcome, ContextDeletionReport } from '../bureau-types/contexts';
import { canonicalJson } from '../canonical-json';
import { sortSummaries } from '../contexts/engine-contexts';
import {
  SessionForkRefusedError,
  type ForkSessionRequest,
  type ForkSessionResult,
} from '../session-fork';
import {
  childSessionWorkflowName,
  commandMemoKey,
  contextDeletionMemoKey,
  contextRecordMemoKey,
  contextRecordWorkflowName,
  contextRefusalMemoKey,
  contextSessionWorkflowName,
  goalAttemptWorkflowName,
  sessionIdOf,
  sessionMemoKey,
  sessionStateQuery,
  sessionWorkflowName,
  unstartableScheduledRunWorkflowName,
  type ContextRecord,
  type SessionIdentity,
  type SessionState,
  type StoredRunResult,
} from './contract';

/**
 * The Workflow ID of a Run, or of a context the driver started: a fresh session's, a forked
 * context's and a scheduled occurrence's (`bureau-<digest>` with an optional suffix).
 */
export const temporalContextPattern = /^bureau-[0-9a-f]{64}(?:-[^@]+)?$/;

/** How long a context record stays open with no Worker to run it; reading it never needs one. */
const RECORD_EXECUTION_TIMEOUT = '1 minute';

/**
 * How long a start's claim on a context fences an archive before its Run exists (COR-3189). A
 * start that has not started its Run by then checks the context again after it starts it, and
 * cancels the Run when an archive or deletion overtook it.
 */
const START_CLAIM_MILLISECONDS = 5 * 60 * 1000;

/** How many times a context write reads the record chain again after another write won a revision. */
const RECORD_WRITE_ATTEMPTS = 16;

/**
 * How many recently claimed Runs a context record names (COR-3189). A read takes them by Workflow
 * ID, so a continuing start that follows a Run's close sees that Run while visibility lags.
 */
const RECENT_RUNS = 16;

export const identitySchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  principal: z.string().min(1),
  sessionId: z.string().min(1),
  commandId: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  scheduleId: z.string().optional(),
  recurringScheduleId: z.string().optional(),
  recurringManual: z.literal(true).optional(),
  goalId: z.string().optional(),
  agentName: z.string().min(1).optional(),
  incarnation: z.string().min(1).optional(),
  parentContextId: z.string().min(1).optional(),
  forkedFromMessageId: z.string().min(1).nullable().optional(),
  delegatedBy: z
    .object({
      runId: z.string().min(1),
      contextId: z.string().min(1),
      agentName: z.string().min(1),
      toolCallId: z.string().min(1),
    })
    .optional(),
});

const recordSchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  principal: z.string().min(1),
  contextId: z.string().min(1),
  incarnation: z.string().min(1),
  revision: z.number().int().min(1),
  title: z.string().nullable(),
  archivedAt: z.string().nullable(),
  deleted: z.boolean(),
  /**
   * Every claim a continuing start made on the context whose Run a later write has not seen end:
   * the Run's Workflow ID and when it was claimed (COR-3189). An archive checks each one.
   */
  claims: z.array(z.object({ workflowId: z.string().min(1), at: z.number() })).optional(),
  /**
   * The Workflow IDs of the context's most recently claimed Runs, newest last, which a read takes
   * by ID beside the ones visibility lists, so a Run it does not list yet still counts.
   */
  recent: z.array(z.string().min(1)).max(RECENT_RUNS).optional(),
});

type StoredContextRecord = z.infer<typeof recordSchema> & ContextRecord;
type Claim = NonNullable<StoredContextRecord['claims']>[number];

/**
 * What an archive leaves at the Workflow ID of a Run a stalled start claimed (COR-3189): the start
 * then cannot start that Run, and it and every retry of its command read the refusal.
 */
const refusalSchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  contextId: z.string().min(1),
  reason: z.literal('archived'),
});

/**
 * A continuing start's hold on its command ID (COR-3189), at the Workflow ID a new session under
 * that command would have, so one command ID names one start across every context and new session.
 */
const reservationSchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  principal: z.string().min(1),
  commandId: z.string().min(1),
  contextId: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});

type CommandReservation = z.infer<typeof reservationSchema>;

/** What a deletion leaves at `<context>-deleted` (COR-3729), until Temporal's retention removes it. */
const deletionSchema = z.object({
  version: z.literal(1),
  scope: z.string().min(1),
  contextId: z.string().min(1),
  principal: z.string().min(1),
});

/** What a listing and a description both say of an execution, which is all a context reads. */
export type WorkflowExecutionInfo = Pick<
  NativeExecutionInfo,
  'type' | 'workflowId' | 'runId' | 'status' | 'startTime'
> & {
  readonly memo?: Record<string, unknown> | undefined;
  readonly closeTime?: Date | undefined;
};

/** The identity a session Run records, for either session Workflow type. */
export function sessionIdentityOf(info: WorkflowExecutionInfo): SessionIdentity | undefined {
  if (
    info.type !== sessionWorkflowName &&
    info.type !== contextSessionWorkflowName &&
    info.type !== goalAttemptWorkflowName &&
    info.type !== childSessionWorkflowName
  ) {
    return undefined;
  }
  const identity = identitySchema.safeParse(info.memo?.[sessionMemoKey]);
  return identity.success ? identity.data : undefined;
}

/**
 * The identity a Run records, a session's or an unstartable occurrence's (COR-3185): every Run a
 * task, an inspection or a cancel reads, which only a session Run of a context is not limited to.
 */
export function runIdentityOf(info: WorkflowExecutionInfo): SessionIdentity | undefined {
  if (info.type !== unstartableScheduledRunWorkflowName) return sessionIdentityOf(info);
  const identity = identitySchema.safeParse(info.memo?.[sessionMemoKey]);
  return identity.success ? identity.data : undefined;
}

/** The identity of a context's root: a session Run, or a forked context's record. */
function rootIdentityOf(info: WorkflowExecutionInfo): SessionIdentity | undefined {
  if (info.type === contextRecordWorkflowName) {
    const identity = identitySchema.safeParse(info.memo?.[sessionMemoKey]);
    return identity.success ? identity.data : undefined;
  }
  return sessionIdentityOf(info);
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export interface ContextRun {
  readonly info: WorkflowExecutionInfo;
  readonly identity: SessionIdentity;
}

/** A context as its retained Workflows describe it (COR-3189). Bureau keeps no index of its own. */
export interface ResolvedContext {
  readonly contextId: string;
  readonly principal: string;
  readonly incarnation: string;
  readonly agentName: string | undefined;
  /** The context's root, while Temporal retains it: its first session Run, or a fork's record. */
  readonly root: ContextRun | undefined;
  /** Every retained session Run of this incarnation, the root's own Run included, oldest first. */
  readonly runs: readonly ContextRun[];
  readonly record: StoredContextRecord | undefined;
}

/** The recent Runs a record names after `claimed` is claimed, newest last. */
function recentRuns(
  prior: readonly string[] | undefined,
  claimed: string | undefined,
): { readonly recent?: string[] } {
  const recent = (prior ?? []).filter((workflowId) => workflowId !== claimed);
  if (claimed !== undefined) recent.push(claimed);
  return recent.length === 0 ? {} : { recent: recent.slice(-RECENT_RUNS) };
}

function archivedAtOf(context: ResolvedContext): string | null {
  return context.record?.archivedAt ?? null;
}

const terminalStatus: Record<string, RunRef['status']> = {
  RUNNING: 'running',
  COMPLETED: 'completed',
  CANCELLED: 'aborted',
  TERMINATED: 'aborted',
  FAILED: 'error',
  TIMED_OUT: 'error',
  CONTINUED_AS_NEW: 'error',
};

function byStart(left: ContextRun, right: ContextRun): number {
  return (
    left.info.startTime.getTime() - right.info.startTime.getTime() ||
    (left.info.workflowId < right.info.workflowId ? -1 : 1)
  );
}

/** The order closed Runs committed in: the first to close first, then the first to start. */
function byClose(left: ContextRun, right: ContextRun): number {
  return (
    (left.info.closeTime?.getTime() ?? 0) - (right.info.closeTime?.getTime() ?? 0) ||
    byStart(left, right)
  );
}

export interface TemporalContextsOptions {
  readonly scope: string;
  readonly client: Pick<Client, 'workflow'>;
  readonly taskQueue: string;
}

/**
 * Finds and changes the contexts a Temporal-backed Bureau started (COR-3189). A context is the
 * Workflow ID of its root, and its incarnation the root's Run ID. Its continuing Runs are found by a
 * visibility query on their Workflow ID prefix, and its title, archive and deletion are immutable
 * revision records whose Workflow ID is the compare-and-set: each write starts the next revision,
 * which only one writer can.
 */
export function createTemporalContexts({ scope, client, taskQueue }: TemporalContextsOptions) {
  const workflows = client.workflow;

  async function describe(workflowId: string, runId?: string) {
    try {
      return await workflows.getHandle(workflowId, runId).describe();
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return undefined;
      throw error;
    }
  }

  async function listed(query: string): Promise<WorkflowExecutionInfo[]> {
    const found: WorkflowExecutionInfo[] = [];
    for await (const info of workflows.list({ query })) found.push(info);
    return found;
  }

  /** A query string literal: Workflow IDs here are the driver's own, and quotes are refused. */
  function quoted(value: string): string {
    if (value.includes("'") || value.includes('\\')) toBadRequest('Invalid context identifier');
    return `'${value}'`;
  }

  function recordId(contextId: string, incarnation: string, revision: number) {
    return `${contextId}-record-${incarnation}-${revision}`;
  }

  function parseRecord(
    info: WorkflowExecutionInfo | undefined,
    contextId: string,
    incarnation: string,
  ): StoredContextRecord | undefined {
    if (info?.type !== contextRecordWorkflowName) return undefined;
    const record = recordSchema.safeParse(info.memo?.[contextRecordMemoKey]);
    if (
      !record.success ||
      record.data.scope !== scope ||
      record.data.contextId !== contextId ||
      record.data.incarnation !== incarnation ||
      info.workflowId !== recordId(contextId, incarnation, record.data.revision)
    ) {
      return undefined;
    }
    return record.data;
  }

  /**
   * The latest revision of a context's state. Visibility gives a starting point, which can lag,
   * and the revisions after it are read by their Workflow IDs, which do not.
   */
  async function latestRecord(contextId: string, incarnation: string) {
    const prefix = `${contextId}-record-${incarnation}-`;
    let latest: StoredContextRecord | undefined;
    for (const info of await listed(`WorkflowId STARTS_WITH ${quoted(prefix)}`)) {
      const record = parseRecord(info, contextId, incarnation);
      if (record !== undefined && record.revision > (latest?.revision ?? 0)) latest = record;
    }
    for (;;) {
      const next = (latest?.revision ?? 0) + 1;
      const record = parseRecord(
        await describe(recordId(contextId, incarnation, next)),
        contextId,
        incarnation,
      );
      if (record === undefined) return latest;
      latest = record;
    }
  }

  /** A context of this Bureau, read from its retained Workflows, or `undefined`. */
  async function resolve(contextId: string): Promise<ResolvedContext | undefined> {
    if (typeof contextId !== 'string' || !temporalContextPattern.test(contextId)) return undefined;
    const [described, continuing] = await Promise.all([
      describe(contextId),
      listed(`WorkflowId STARTS_WITH ${quoted(`${contextId}-run-`)}`),
    ]);
    const rootIdentity = described === undefined ? undefined : rootIdentityOf(described);
    const root =
      described !== undefined &&
      rootIdentity?.scope === scope &&
      sessionIdOf(rootIdentity, described.workflowId) === contextId
        ? { info: described, identity: rootIdentity }
        : undefined;
    const candidates = continuing
      .flatMap((info) => {
        const identity = sessionIdentityOf(info);
        return identity?.scope === scope &&
          identity.sessionId === contextId &&
          identity.scheduleId === undefined &&
          identity.incarnation !== undefined
          ? [{ info, identity }]
          : [];
      })
      .toSorted(byStart);
    // The root names the incarnation while it is retained; after it expires, the newest Run does.
    const incarnation = root?.info.runId ?? candidates.at(-1)?.identity.incarnation;
    const principal = root?.identity.principal ?? candidates.at(-1)?.identity.principal;
    if (incarnation === undefined || principal === undefined) return undefined;
    const record = await latestRecord(contextId, incarnation);
    if (record?.deleted === true) return undefined;
    // Visibility can lag both ways: a Run not listed yet, or one listed as running after it closed.
    // So the Runs the record names, and every Run listed as running, are read again by ID, and
    // what that read says replaces what visibility said.
    const byId = new Map(candidates.map((candidate) => [candidate.info.workflowId, candidate]));
    const reread = new Set([
      ...(record?.recent ?? []),
      ...candidates
        .filter(({ info }) => info.status.name === 'RUNNING')
        .map(({ info }) => info.workflowId),
    ]);
    await Promise.all(
      [...reread].map(async (workflowId) => {
        const info = await describe(workflowId);
        const identity = info === undefined ? undefined : sessionIdentityOf(info);
        if (
          info !== undefined &&
          identity?.scope === scope &&
          identity.sessionId === contextId &&
          identity.scheduleId === undefined
        ) {
          byId.set(workflowId, { info, identity });
        }
      }),
    );
    const runs = [
      ...(root !== undefined && root.info.type !== contextRecordWorkflowName ? [root] : []),
      ...[...byId.values()].filter(
        ({ identity }) => identity.incarnation === incarnation && identity.principal === principal,
      ),
    ].toSorted(byStart);
    const agentName =
      root?.identity.agentName ??
      runs.find(({ identity }) => identity.agentName !== undefined)?.identity.agentName ??
      (root === undefined ? undefined : await legacyAgentName(root.info));
    return { contextId, principal, incarnation, agentName, root, runs, record };
  }

  /**
   * The decoded start input of a Workflow, which holds a fork's conversation, a 0.1.0 agent and
   * the conversation a Run started from. It is the first event of the history, read alone.
   */
  async function startInput(info: WorkflowExecutionInfo): Promise<unknown> {
    const { history } = await workflows.workflowService.getWorkflowExecutionHistory({
      namespace: workflows.options.namespace,
      execution: { workflowId: info.workflowId, runId: info.runId },
      maximumPageSize: 1,
    });
    const payloads =
      history?.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads ?? [];
    const converter = workflows.options.loadedDataConverter;
    let decoded = [...payloads];
    for (const codec of converter.payloadCodecs.toReversed()) decoded = await codec.decode(decoded);
    const [first] = decoded;
    return first === undefined ? undefined : converter.payloadConverter.fromPayload(first);
  }

  /** A Run recorded before identities named their agent carries it in its start input. */
  async function legacyAgentName(info: WorkflowExecutionInfo): Promise<string | undefined> {
    if (info.type !== sessionWorkflowName) return undefined;
    const start = await startInput(info);
    return typeof start === 'object' &&
      start !== null &&
      'agentName' in start &&
      typeof start.agentName === 'string'
      ? start.agentName
      : undefined;
  }

  /** The conversation a closed Run committed, or `undefined` when it committed none. */
  async function committedConversation(run: ContextRun) {
    const handle = workflows.getHandle(run.info.workflowId, run.info.runId);
    if (run.info.status.name === 'COMPLETED') {
      const stored: StoredRunResult | undefined = await handle.result();
      return stored?.conversation;
    }
    const state = await handle.query<SessionState>(sessionStateQuery);
    return state.result?.conversation;
  }

  /** The conversation a Run started from: its start input's, or none for a message alone. */
  async function baseOf(run: ContextRun): Promise<ConversationHistory> {
    const start = await startInput(run.info);
    const input =
      typeof start === 'object' && start !== null && 'input' in start ? start.input : undefined;
    const seeded =
      typeof input === 'object' && input !== null && 'conversation' in input
        ? input.conversation
        : undefined;
    return isConversationHistory(seeded) ? seeded : new Conversation().current;
  }

  /**
   * The context's conversation as it stands, committed as Weft commits a session's (COR-3189): a
   * fork's own conversation, or the first closed Run's, and then each later closed Run's rows past
   * the conversation it started from, appended in the order the Runs closed. Concurrent Runs each
   * keep their turns, whichever closed last. A Run that committed none, such as one its review
   * denied, adds nothing.
   */
  async function conversationOf(context: ResolvedContext): Promise<ConversationHistory> {
    let current: ConversationHistory | undefined;
    if (context.root?.info.type === contextRecordWorkflowName) {
      const forked = await startInput(context.root.info);
      if (isConversationHistory(forked)) current = forked;
    }
    for (const run of context.runs
      .filter(({ info }) => info.status.name !== 'RUNNING')
      .toSorted(byClose)) {
      const committed = await committedConversation(run);
      if (committed === undefined) continue;
      current =
        current === undefined
          ? committed
          : appendConversationMessages(current, committed, await baseOf(run));
    }
    return current ?? new Conversation().current;
  }

  function metadataOf(context: ResolvedContext): AgentSession['metadata'] {
    const identity = context.root?.identity;
    return {
      [SESSION_OWNER_METADATA_KEY]: context.principal,
      ...(context.record?.title == null
        ? {}
        : { [SESSION_TITLE_METADATA_KEY]: context.record.title }),
      ...(context.record?.archivedAt == null
        ? {}
        : { [SESSION_ARCHIVED_AT_METADATA_KEY]: context.record.archivedAt }),
      ...(identity?.parentContextId === undefined
        ? {}
        : {
            [SESSION_PARENT_METADATA_KEY]: identity.parentContextId,
            ...(identity.forkedFromMessageId == null
              ? {}
              : { [SESSION_FORKED_FROM_MESSAGE_METADATA_KEY]: identity.forkedFromMessageId }),
          }),
    };
  }

  /** The context as a Weft-backed Bureau's `contexts.get` returns a session. */
  async function sessionOf(context: ResolvedContext): Promise<AgentSession> {
    const conversationHistory = await conversationOf(context);
    const first = context.root?.info ?? context.runs[0]?.info;
    const activity = context.runs.map(
      ({ info }) => info.closeTime?.getTime() ?? info.startTime.getTime(),
    );
    const createdAt = (first?.startTime ?? new Date(0)).toISOString();
    return {
      id: context.contextId,
      agentName: context.agentName ?? '',
      conversationHistory,
      incarnation: context.incarnation,
      revision: context.runs.length + (context.record?.revision ?? 0),
      runs: context.runs.map(({ info, identity }, sequence) => ({
        runId: `${info.workflowId}@${info.runId}`,
        sequence,
        status: terminalStatus[info.status.name] ?? 'error',
        startedAt: info.startTime.toISOString(),
        agentName: identity.agentName ?? context.agentName ?? '',
      })),
      metadata: metadataOf(context),
      createdAt,
      updatedAt: activity.length === 0 ? createdAt : new Date(Math.max(...activity)).toISOString(),
    };
  }

  /**
   * The claims a write keeps: every one but those whose Run the writer saw end and those `released`
   * names, then the start's own `claimed`, if it made one.
   */
  function keptClaims(
    context: ResolvedContext,
    claimed: string | undefined,
    released: readonly string[] | undefined,
  ): { readonly claims?: Claim[] } {
    const ended = new Set(
      context.runs
        .filter(({ info }) => info.status.name !== 'RUNNING')
        .map(({ info }) => info.workflowId),
    );
    const claims = (context.record?.claims ?? []).filter(
      ({ workflowId }) =>
        !ended.has(workflowId) && workflowId !== claimed && !released?.includes(workflowId),
    );
    if (claimed !== undefined) claims.push({ workflowId: claimed, at: Date.now() });
    return claims.length === 0 ? {} : { claims };
  }

  /**
   * Writes the context's next revision, compare-and-set on its Workflow ID: when another write won
   * that revision, the context is read again and `change` decides again. `change` answers the
   * state to write, or `undefined` to write nothing; `claim` adds a start's claim, and `release`
   * drops claims that need no more checking. With `incarnation`, the write is for that incarnation
   * alone: when the context, as first given or read again after a lost revision, is gone or is
   * another incarnation, such as one restarted under the same command after a deletion, it answers
   * `undefined` and writes nothing (COR-3189).
   */
  async function writeRecord<T>(
    contextId: string,
    change: (context: ResolvedContext) =>
      | {
          readonly write: Partial<Omit<ContextRecord, 'version' | 'revision'>>;
          readonly claim?: string;
          readonly release?: readonly string[];
          readonly answer: T;
        }
      | { readonly answer: T; readonly write?: undefined }
      | Promise<
          | {
              readonly write: Partial<Omit<ContextRecord, 'version' | 'revision'>>;
              readonly claim?: string;
              readonly release?: readonly string[];
              readonly answer: T;
            }
          | { readonly answer: T; readonly write?: undefined }
        >,
    options: {
      readonly initial?: ResolvedContext | undefined;
      readonly incarnation?: string | undefined;
    } = {},
  ): Promise<{ readonly answer: T; readonly context: ResolvedContext } | undefined> {
    const { incarnation } = options;
    let context: ResolvedContext | undefined = options.initial ?? (await resolve(contextId));
    for (let attempt = 0; attempt < RECORD_WRITE_ATTEMPTS; attempt += 1) {
      if (incarnation !== undefined && context?.incarnation !== incarnation) return undefined;
      if (context === undefined)
        throw new BureauError(`Context "${contextId}" was not found`, 'NOT_FOUND');
      const decided = await change(context);
      if (decided.write === undefined) return { answer: decided.answer, context };
      const revision = (context.record?.revision ?? 0) + 1;
      const record: StoredContextRecord = {
        version: 1,
        scope,
        principal: context.principal,
        contextId,
        incarnation: context.incarnation,
        title: context.record?.title ?? null,
        archivedAt: context.record?.archivedAt ?? null,
        deleted: false,
        ...decided.write,
        revision,
        // Every write carries the claims forward, so each one fences an archive until its Run
        // has ended or it lapses and the archive refuses its start.
        ...keptClaims(context, decided.claim, decided.release),
        ...recentRuns(context.record?.recent, decided.claim),
      };
      try {
        await workflows.start(contextRecordWorkflowName, {
          workflowId: recordId(contextId, context.incarnation, revision),
          taskQueue,
          args: [],
          memo: { [contextRecordMemoKey]: record },
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          workflowExecutionTimeout: RECORD_EXECUTION_TIMEOUT,
        });
        return { answer: decided.answer, context: { ...context, record } };
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
        context = await resolve(contextId);
      }
    }
    throw new BureauError(
      `Context "${contextId}" kept changing while it was being written; try again.`,
      'CONFLICT',
    );
  }

  /** The refusal an archive left at a stalled start's Run, or `undefined` for anything else. */
  function refusalOf(info: WorkflowExecutionInfo | undefined) {
    if (info?.type !== contextRecordWorkflowName) return undefined;
    const refusal = refusalSchema.safeParse(info.memo?.[contextRefusalMemoKey]);
    return refusal.success && refusal.data.scope === scope ? refusal.data : undefined;
  }

  /**
   * Where a continuing start's Run is, or goes (COR-3189). Its Workflow ID is `baseId`, and after
   * each refusal an archive left there, the next of `baseId-1`, `baseId-2` and so on: answers the
   * first that holds anything but a refusal, as `found`, or the first free one. A start at a later
   * Workflow ID is refused while its context stays archived, so a refusal stands only as long as
   * the archive does, as on Weft.
   */
  async function runSlot(baseId: string): Promise<{
    readonly workflowId: string;
    readonly found?: WorkflowExecutionDescription;
  }> {
    for (let index = 0; ; index += 1) {
      const workflowId = index === 0 ? baseId : `${baseId}-${index}`;
      const found = await describe(workflowId);
      if (found === undefined) return { workflowId };
      if (refusalOf(found) === undefined) return { workflowId, found };
    }
  }

  function deletionId(contextId: string) {
    return `${contextId}-deleted`;
  }

  /**
   * The owner of the context `contextId` when it was deleted (COR-3729), or `undefined` when it was
   * not, or when Temporal's retention removed what says so. It is read by Workflow ID, never from
   * visibility, so it answers as soon as the deletion is recorded.
   */
  async function deletedOwner(contextId: string): Promise<string | undefined> {
    if (typeof contextId !== 'string' || !temporalContextPattern.test(contextId)) return undefined;
    const info = await describe(deletionId(contextId));
    if (info?.type !== contextRecordWorkflowName) return undefined;
    const deletion = deletionSchema.safeParse(info.memo?.[contextDeletionMemoKey]);
    return deletion.success &&
      deletion.data.scope === scope &&
      deletion.data.contextId === contextId
      ? deletion.data.principal
      : undefined;
  }

  /** Leaves what {@link deletedOwner} reads. */
  async function recordDeletion(contextId: string, principal: string): Promise<void> {
    try {
      await workflows.start(contextRecordWorkflowName, {
        workflowId: deletionId(contextId),
        taskQueue,
        args: [],
        memo: {
          [contextDeletionMemoKey]: {
            version: 1,
            scope,
            contextId,
            principal,
          } satisfies z.infer<typeof deletionSchema>,
        },
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        workflowExecutionTimeout: RECORD_EXECUTION_TIMEOUT,
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }

  /** Deletes one Workflow Execution, ending it first when it runs; one already gone is no failure. */
  async function removeExecution(workflowId: string, runId: string): Promise<void> {
    try {
      await workflows.workflowService.deleteWorkflowExecution({
        namespace: workflows.options.namespace,
        workflowExecution: { workflowId, runId },
      });
    } catch (error) {
      if (!(error instanceof WorkflowNotFoundError) && !isNotFound(error)) throw error;
    }
  }

  /**
   * Refuses a command whose context was deleted (COR-3729). The ID is derived from the owner and the
   * command, so whoever sends it is the owner. It answers before the root is looked for, which
   * Temporal may keep for a while after the deletion.
   */
  async function assertNotDeleted(contextId: string): Promise<void> {
    if ((await deletedOwner(contextId)) !== undefined) throw new ContextDeletedError(contextId);
  }

  /**
   * Refuses a root that was started beside a deletion of its context, and removes it (COR-3729). A
   * deletion is recorded before the old root goes, so a root that could take its Workflow ID finds
   * the record here.
   */
  async function withdrawIfDeleted(contextId: string, rootRunId: string): Promise<void> {
    if ((await deletedOwner(contextId)) === undefined) return;
    await removeExecution(contextId, rootRunId);
    throw new ContextDeletedError(contextId);
  }

  /** A continuing start's hold on its command ID, or `undefined` for anything else. */
  function reservationOf(info: WorkflowExecutionInfo | undefined) {
    if (info?.type !== contextRecordWorkflowName) return undefined;
    const reservation = reservationSchema.safeParse(info.memo?.[commandMemoKey]);
    return reservation.success && reservation.data.scope === scope ? reservation.data : undefined;
  }

  /**
   * Where a claimed Run stands: `live` while it runs, or while it does not exist yet and its
   * claim is within the claim window; `lapsed` when it does not exist past that window; `ended`
   * once it has ended or was refused.
   */
  function claimStateOf(claim: Claim, claimed: WorkflowExecutionInfo | undefined) {
    if (claimed === undefined) {
      return Date.now() - claim.at < START_CLAIM_MILLISECONDS ? 'live' : 'lapsed';
    }
    return refusalOf(claimed) === undefined && claimed.status.name === 'RUNNING' ? 'live' : 'ended';
  }

  /**
   * Takes a lapsed claim's Run Workflow ID for a refusal (COR-3189), so the start that claimed it
   * can never start its Run: it, and every retry of its command, reads the refusal instead. A Run
   * that started first keeps its ID, and answers where it stands.
   */
  async function refuseStalledStart(context: ResolvedContext, workflowId: string) {
    try {
      await workflows.start(contextRecordWorkflowName, {
        workflowId,
        taskQueue,
        args: [],
        memo: {
          [contextRefusalMemoKey]: {
            version: 1,
            scope,
            contextId: context.contextId,
            reason: 'archived',
          } satisfies z.infer<typeof refusalSchema>,
        },
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        workflowExecutionTimeout: RECORD_EXECUTION_TIMEOUT,
      });
      return 'ended';
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      const started = await describe(workflowId);
      return started !== undefined &&
        refusalOf(started) === undefined &&
        started.status.name === 'RUNNING'
        ? 'live'
        : 'ended';
    }
  }

  /**
   * Holds a continuing start's command ID (COR-3189) at `workflowId`, the Workflow ID a new
   * session under that command has, as Weft's command ledger holds a request ID: answers once this
   * start holds it, and otherwise what holds it, for the caller to refuse.
   */
  async function reserveCommand(
    workflowId: string,
    reservation: CommandReservation,
  ): Promise<WorkflowExecutionInfo | undefined> {
    try {
      await workflows.start(contextRecordWorkflowName, {
        workflowId,
        taskQueue,
        args: [],
        memo: { [commandMemoKey]: reservation },
        workflowIdReusePolicy: 'REJECT_DUPLICATE',
        workflowExecutionTimeout: RECORD_EXECUTION_TIMEOUT,
      });
      return undefined;
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
    const held = await describe(workflowId);
    const prior = reservationOf(held);
    // A retry of this start, after it reserved the command and before its Run started.
    if (
      prior?.contextId === reservation.contextId &&
      prior.principal === reservation.principal &&
      prior.digest === reservation.digest
    ) {
      return undefined;
    }
    if (held === undefined) {
      throw new BureauError(
        `The command "${reservation.commandId}" could not be reserved; retry it.`,
        'CONFLICT',
      );
    }
    return held;
  }

  /**
   * Decides an archive against every claim on the context (COR-3189): a live one keeps it busy,
   * and a lapsed one's start is refused before the archive is written. Answers the claims that need
   * no more checking.
   */
  async function settleClaims(context: ResolvedContext): Promise<readonly string[]> {
    const claims = context.record?.claims ?? [];
    const states = await Promise.all(
      claims.map(async (claim) => claimStateOf(claim, await describe(claim.workflowId))),
    );
    if (states.includes('live')) throw new ContextBusyError(context.contextId);
    for (const [index, claim] of claims.entries()) {
      if (states[index] !== 'lapsed') continue;
      if ((await refuseStalledStart(context, claim.workflowId)) === 'live') {
        throw new ContextBusyError(context.contextId);
      }
    }
    return claims.map(({ workflowId }) => workflowId);
  }

  function validTitle(title: string | null): string | null {
    const trimmed = title === null ? null : typeof title === 'string' ? title.trim() : undefined;
    if (
      trimmed === undefined ||
      (trimmed !== null && (trimmed === '' || trimmed.length > SESSION_TITLE_OVERRIDE_LIMIT))
    ) {
      throw new BureauError(
        `A session title is 1 to ${SESSION_TITLE_OVERRIDE_LIMIT} characters, or null to clear it`,
        'BAD_REQUEST',
      );
    }
    return trimmed;
  }

  function sameIncarnation(context: ResolvedContext | undefined, incarnation: string | undefined) {
    return (
      context !== undefined && (incarnation === undefined || context.incarnation === incarnation)
    );
  }

  async function archiveOutcome(
    contextId: string,
    archived: boolean,
    incarnation: string | undefined,
  ): Promise<ContextArchiveOutcome | undefined> {
    const initial = await resolve(contextId);
    if (!sameIncarnation(initial, incarnation)) return undefined;
    const written = await writeRecord<ContextArchiveOutcome>(
      contextId,
      async (context) => {
        const current = archivedAtOf(context);
        if ((current !== null) === archived) {
          return { answer: { contextId, changed: false, archivedAt: current } };
        }
        if (!archived) {
          return {
            write: { archivedAt: null },
            answer: { contextId, changed: true, archivedAt: null },
          };
        }
        if (context.root?.identity.goalId !== undefined)
          throw new ContextNotArchivableError(contextId);
        if (context.runs.some(({ info }) => info.status.name === 'RUNNING')) {
          throw new ContextBusyError(contextId);
        }
        const settled = await settleClaims(context);
        const archivedAt = new Date().toISOString();
        return {
          write: { archivedAt },
          release: settled,
          answer: { contextId, changed: true, archivedAt },
        };
      },
      { initial, incarnation },
    );
    return written?.answer;
  }

  function quotedTypes() {
    return [
      sessionWorkflowName,
      contextSessionWorkflowName,
      goalAttemptWorkflowName,
      contextRecordWorkflowName,
    ]
      .map((name) => `'${name}'`)
      .join(', ');
  }

  return {
    resolve,
    conversationOf,
    sessionOf,
    archivedAtOf,
    refusalOf,
    runSlot,
    reservationOf,
    reserveCommand,
    deletedOwner,
    assertNotDeleted,
    withdrawIfDeleted,
    writeRecord,
    latestRecord,
    describe,
    digest,

    /** The owner of a context of this Bureau, or `undefined`. */
    async owner(contextId: string): Promise<string | undefined> {
      const context = await resolve(contextId);
      return context?.principal;
    },

    async get(contextId: string): Promise<AgentSession | undefined> {
      const context = await resolve(contextId);
      return context === undefined ? undefined : sessionOf(context);
    },

    /**
     * The summaries of this Bureau's Temporal contexts, filtered, sorted and paged as a session
     * store lists, read from one visibility listing of the driver's Workflows.
     */
    async list(options?: SessionListOptions): Promise<SessionSummary[]> {
      const ids = new Set<string>();
      for (const info of await listed(`WorkflowType IN (${quotedTypes()})`)) {
        const identity = rootIdentityOf(info);
        if (identity?.scope !== scope) continue;
        if (identity.scheduleId === undefined && identity.incarnation !== undefined) {
          ids.add(identity.sessionId);
        } else if (sessionIdOf(identity, info.workflowId) === info.workflowId) {
          ids.add(info.workflowId);
        }
      }
      const summaries: SessionSummary[] = [];
      for (const id of ids) {
        const context = await resolve(id);
        if (context === undefined) continue;
        const summary = summarizeSession(await sessionOf(context));
        if (
          (options?.agentName === undefined || summary.agentName === options.agentName) &&
          (options?.owner === undefined || summary.owner === options.owner) &&
          (options?.origin === undefined || sessionOriginOf(summary.metadata) === options.origin) &&
          (options?.origin !== undefined ||
            options?.excludeOrigins === undefined ||
            !options.excludeOrigins.includes(sessionOriginOf(summary.metadata))) &&
          (options?.archived === undefined ||
            options.archived === 'include' ||
            (sessionArchivedAtOf(summary.metadata) !== null) === (options.archived === 'only')) &&
          (options?.titleContains === undefined ||
            (summary.title !== null &&
              summary.title.toLowerCase().includes(options.titleContains.toLowerCase()))) &&
          (options?.matches === undefined || options.matches(summary))
        ) {
          summaries.push(summary);
        }
      }
      return sortSummaries(summaries, options);
    },

    async rename(
      contextId: string,
      title: string | null,
      options?: { readonly incarnation?: string | undefined },
    ): Promise<AgentSession | undefined> {
      const next = validTitle(title);
      const initial = await resolve(contextId);
      if (!sameIncarnation(initial, options?.incarnation)) return undefined;
      const written = await writeRecord(
        contextId,
        (current) =>
          current.record?.title === next || (current.record === undefined && next === null)
            ? { answer: undefined }
            : { write: { title: next }, answer: undefined },
        { initial, incarnation: options?.incarnation },
      );
      return written === undefined ? undefined : sessionOf(written.context);
    },

    archive(contextId: string, options?: { readonly incarnation?: string | undefined }) {
      return archiveOutcome(contextId, true, options?.incarnation);
    },

    unarchive(contextId: string, options?: { readonly incarnation?: string | undefined }) {
      return archiveOutcome(contextId, false, options?.incarnation);
    },

    /**
     * Branches a context at the end of a Run (COR-3189): a new context owned by `request.owner`
     * whose conversation is the context's, every closed Run's turns merged, through
     * `throughMessageId`, which must be the last reply of a closed Run, or empty for `null`. The fork's root is a record started under an ID derived from the
     * command, so an exact retry answers the same context and creates nothing more. A Temporal
     * context has no steering, so nothing is carried.
     */
    async fork(contextId: string, request: ForkSessionRequest): Promise<ForkSessionResult> {
      const { owner, commandId, throughMessageId } = request;
      if (typeof owner !== 'string' || owner.trim().length === 0) {
        toBadRequest('"owner" must identify the owner of the new context');
      }
      if (typeof commandId !== 'string' || commandId.trim().length === 0) {
        toBadRequest('"commandId" must be a non-empty string');
      }
      if (throughMessageId !== null && typeof throughMessageId !== 'string') {
        toBadRequest('"throughMessageId" must be a message id or null');
      }
      const forkId = `bureau-${digest(['fork', scope, owner, commandId])}`;
      const identity: SessionIdentity = {
        version: 1,
        scope,
        principal: owner,
        sessionId: forkId,
        commandId: `fork/${commandId}`,
        digest: digest(['fork', contextId, throughMessageId]),
        parentContextId: contextId,
        forkedFromMessageId: throughMessageId,
      };
      const forked = {
        contextId: forkId,
        carriedOverride: null,
        carriedEffort: null,
        carriedPermissionMode: null,
      };
      const replay = (info: WorkflowExecutionInfo) => {
        const prior = rootIdentityOf(info);
        if (prior?.digest !== identity.digest || prior.principal !== owner) {
          throw new SessionForkRefusedError(
            'command-conflict',
            `The fork command "${commandId}" already names a different branch.`,
          );
        }
        return forked;
      };
      await assertNotDeleted(forkId);
      const existing = await describe(forkId);
      if (existing !== undefined) return replay(existing);
      const parent = await resolve(contextId);
      if (parent === undefined) {
        throw new BureauError(`Context "${contextId}" was not found`, 'NOT_FOUND');
      }
      let history = new Conversation().current;
      if (throughMessageId !== null) {
        // A branch point is the last row of a closed Run's committed conversation, an assistant
        // reply; concurrent Runs each commit their own, so every closed Run is a candidate.
        let branched = false;
        let seen = false;
        for (const run of parent.runs.filter(({ info }) => info.status.name !== 'RUNNING')) {
          const committed = await committedConversation(run);
          if (committed === undefined) continue;
          if (!Object.hasOwn(committed.messages, throughMessageId)) continue;
          seen = true;
          if (
            committed.ids.at(-1) === throughMessageId &&
            committed.messages[throughMessageId]?.role === 'assistant'
          ) {
            branched = true;
            break;
          }
        }
        if (!branched) {
          throw seen
            ? new SessionForkRefusedError(
                'not-a-branch-point',
                `Message "${throughMessageId}" is not the last reply of a Run that has ended.`,
              )
            : new SessionForkRefusedError(
                'message-not-found',
                `Message "${throughMessageId}" is not in context "${contextId}".`,
              );
        }
        // The fork copies the context's conversation, every closed Run's turns merged, through the
        // branch point, as Weft cuts a session's history, not the one Run's own conversation.
        const session = await sessionOf(parent);
        if (!session.conversationHistory.ids.includes(throughMessageId)) {
          throw new SessionForkRefusedError(
            'message-not-found',
            `Message "${throughMessageId}" is not in context "${contextId}".`,
          );
        }
        history = historyThroughMessage(session, throughMessageId);
      }
      let root: { readonly firstExecutionRunId: string };
      try {
        root = await workflows.start(contextRecordWorkflowName, {
          workflowId: forkId,
          taskQueue,
          args: [history],
          memo: {
            [sessionMemoKey]: {
              ...identity,
              ...(parent.agentName === undefined ? {} : { agentName: parent.agentName }),
            },
          },
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          workflowExecutionTimeout: RECORD_EXECUTION_TIMEOUT,
        });
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
        const raced = await describe(forkId);
        if (raced === undefined) throw error;
        return replay(raced);
      }
      await withdrawIfDeleted(forkId, root.firstExecutionRunId);
      return forked;
    },

    /**
     * Deletes a context (COR-3189): first a `deleted` revision, which every later start, input and
     * read meets as a context that does not exist; then the record that keeps the context's ID taken
     * (COR-3729); then it cancels every Run still going and deletes every Workflow of the context but
     * those two, which Temporal removes with its retention.
     * It resolves when every Run it canceled has ended.
     */
    async delete(
      contextId: string,
      options?: { readonly incarnation?: string | undefined },
    ): Promise<ContextDeletionReport> {
      const initial = await resolve(contextId);
      if (initial === undefined || !sameIncarnation(initial, options?.incarnation)) {
        return { deleted: false, tasks: [] };
      }
      const written = await writeRecord(
        contextId,
        () => ({ write: { deleted: true, title: null, archivedAt: null }, answer: undefined }),
        { initial, incarnation: options?.incarnation },
      );
      if (written === undefined) return { deleted: false, tasks: [] };
      const fenced = written.context;
      // Before anything is removed: the ID of a deleted context stays taken.
      await recordDeletion(contextId, fenced.principal);
      // Every claimed Run the read did not find, so a Run a start brought up meanwhile ends too.
      const known = new Set(fenced.runs.map(({ info }) => info.workflowId));
      const claimed = await Promise.all(
        (fenced.record?.claims ?? [])
          .filter(({ workflowId }) => !known.has(workflowId))
          .map(({ workflowId }) => describe(workflowId)),
      );
      const extra = claimed.flatMap((info) =>
        info === undefined || refusalOf(info) !== undefined ? [] : [info],
      );
      const live = [...fenced.runs.map(({ info }) => info), ...extra].filter(
        (info) => info.status.name === 'RUNNING',
      );
      const tasks = live.map((info) => {
        const handle = workflows.getHandle(info.workflowId, info.runId);
        const closed: Promise<CleanupAcknowledgement> = handle
          .cancel()
          .then(() => handle.result())
          .then(
            () => ({ status: 'completed' }) as const,
            (error: unknown) =>
              error instanceof WorkflowFailedError
                ? ({ status: 'completed' } as const)
                : ({ status: 'failed', error } as const),
          );
        return { taskId: `${info.workflowId}@${info.runId}`, closed };
      });
      await Promise.all(tasks.map(({ closed }) => closed));
      const kept = new Set([
        recordId(contextId, fenced.incarnation, fenced.record?.revision ?? 0),
        deletionId(contextId),
      ]);
      const owned = await listed(`WorkflowId STARTS_WITH ${quoted(`${contextId}-`)}`);
      for (const info of [
        ...(fenced.root === undefined ? [] : [fenced.root.info]),
        ...owned,
        ...extra,
      ]) {
        if (!kept.has(info.workflowId)) await removeExecution(info.workflowId, info.runId);
      }
      return { deleted: true, tasks };
    },

    /** Refuses new work on an archived context, as a Weft-backed Bureau does. */
    assertOpen(context: ResolvedContext): void {
      if (archivedAtOf(context) !== null) throw new ContextArchivedError(context.contextId);
    },

    recordIdOf: recordId,
    quoted,
    listed,
    startInput,
  };
}

/** Whether a Temporal service call failed because the execution does not exist (gRPC `NOT_FOUND`). */
function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 5;
}
