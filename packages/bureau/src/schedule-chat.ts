/**
 * COR-3729 — whether an agent schedule can go on in the chat its fires continue.
 *
 * A fire is refused when the chat was deleted, is archived, belongs to another agent, or isn't the
 * schedule owner's to find. The schedule is then held: Bureau pauses it, so it starts nothing until
 * its owner has it continue in a new chat, or the chat can take it again (an unarchive), which
 * releases it. Why is never stored: it is read from the schedule, the session and the record of the
 * chat's deletion each time, so it cannot go stale.
 *
 * What says that Bureau, and no person, paused the schedule is a record of its own
 * ({@link scheduleChatHoldKey}). It is written in the same batch as the pause and removed in the
 * same batch as whatever ends it, so a record that is there means a schedule that is paused.
 */
import {
  type AgentSession,
  type ScheduledAgentRunInput,
  type SessionStore,
  sessionArchivedAtOf,
} from '@lostgradient/operative';
import {
  type BatchOperation,
  type ConditionalBatchCondition,
  type ConditionalTextValueStore,
  encodeStorageKeyComponent,
} from '@lostgradient/storage';
import { type Engine, KEYS } from '@lostgradient/weft';

import { BureauError } from './bureau-errors';
import { type ContextTombstone, readContextTombstone } from './context-tombstone';
import { ownerOrLocal } from './owner-of-record';
import { storedScheduleStateOf } from './schedule-editor';
import { isSessionAuthorityAuthorized } from './session-authority';
import type { WorkflowScheduleBlocker } from './workflow-runtime';
import { storedAgentInputOf, workflowScheduleOwnerOf } from './workflow-schedule';

/** Why a schedule can't go on in its chat. A chat of another owner reads as one that isn't there. */
export const SCHEDULE_CHAT_CAUSES = [
  'chat-deleted',
  'chat-archived',
  'chat-of-another-agent',
  'chat-not-found',
] as const;

/** One of {@link SCHEDULE_CHAT_CAUSES}. */
export type ScheduleChatCause = (typeof SCHEDULE_CHAT_CAUSES)[number];

/** Why an agent schedule won't start (COR-3729): its fires can't go on in the chat they continue. */
export interface ScheduleChatBlocker {
  /** What is wrong with the chat. The chat's own ID is never served. */
  readonly kind: ScheduleChatCause;
  /**
   * The status the schedule holds while it is blocked: `active` when Bureau holds it for its chat
   * (it was active, and goes on in a new chat), else the engine's own status.
   */
  readonly status: 'active' | 'paused';
}

/** Why a schedule won't start: its workflow's file, or its chat. */
export type ScheduleBlocker = WorkflowScheduleBlocker | ScheduleChatBlocker;

/** The sentence that names each cause, for a refusal a person or a client reads. */
const CAUSE_SENTENCES: Readonly<Record<ScheduleChatCause, string>> = {
  'chat-deleted': 'its chat was deleted',
  'chat-archived': 'its chat is archived',
  'chat-of-another-agent': 'its chat belongs to another agent',
  'chat-not-found': 'its chat was not found',
};

/**
 * A resume or a run now of a schedule that can't go on in its chat (COR-3729). It is a `CONFLICT`
 * `BureauError` whose `reason` is the cause; nothing was started or stored.
 */
export class ScheduleChatUnavailableError extends BureauError {
  /** The stable reason a client branches on. */
  readonly reason: ScheduleChatCause;

  constructor(cause: ScheduleChatCause) {
    super(
      `The schedule can't run: ${CAUSE_SENTENCES[cause]}. Continue it in a new chat.`,
      'CONFLICT',
    );
    this.name = 'ScheduleChatUnavailableError';
    this.reason = cause;
  }
}

/** What the keys of every record of a hold begin with. */
const SCHEDULE_CHAT_HOLD_PREFIX = 'schedule-chat-hold:v1:';

/** The value of a record of a hold: that it is there is all it says. */
const HELD = new TextEncoder().encode('1');

/** The key of the record that Bureau holds schedule `scheduleId` for its chat. */
function scheduleChatHoldKey(scheduleId: string): string {
  return `${SCHEDULE_CHAT_HOLD_PREFIX}${encodeStorageKeyComponent(scheduleId)}`;
}

/** The operation that writes the record of a hold, with the pause that makes it. */
export function writesChatHold(scheduleId: string): BatchOperation {
  return { type: 'put', key: scheduleChatHoldKey(scheduleId), value: HELD };
}

/** The operation that removes the record of a hold, with whatever ends it. */
export function removesChatHold(scheduleId: string): BatchOperation {
  return { type: 'delete', key: scheduleChatHoldKey(scheduleId) };
}

/** The condition that schedule `scheduleId` is held for its chat as the write lands. */
export function whileHeldForChat(scheduleId: string): ConditionalBatchCondition {
  return { key: scheduleChatHoldKey(scheduleId), expectedValue: HELD };
}

/** The owner a schedule's fires run as, and whose chat they may continue. */
function fireOwnerOf(input: ScheduledAgentRunInput): string {
  return input.workspaceAuthority?.authorizingOwner ?? ownerOrLocal(input.principal);
}

/**
 * Why the fires of the schedule of `input` can't go on in their chat, or `undefined` when they can.
 * A chat that was never made is one: the schedule's first fire makes it.
 */
function scheduleChatCause(
  input: ScheduledAgentRunInput,
  session: AgentSession | undefined,
  tombstone: ContextTombstone | 'unreadable' | undefined,
): ScheduleChatCause | undefined {
  const owner = fireOwnerOf(input);
  if (tombstone !== undefined) {
    return tombstone !== 'unreadable' && tombstone.owner === owner
      ? 'chat-deleted'
      : 'chat-not-found';
  }
  if (session === undefined) return undefined;
  if (!isSessionAuthorityAuthorized(session.metadata, owner)) return 'chat-not-found';
  if (sessionArchivedAtOf(session.metadata) !== null) return 'chat-archived';
  // An agent that was renamed keeps the chats it began under its old name.
  const formerAgentName: unknown = Object.hasOwn(input, 'renamedSessionAgentName')
    ? Reflect.get(input, 'renamedSessionAgentName')
    : undefined;
  if (session.agentName !== input.agentName && session.agentName !== formerAgentName) {
    return 'chat-of-another-agent';
  }
  return undefined;
}

/** What {@link readScheduleChat} reads from. */
export interface ScheduleChatStores {
  readonly durable: { readonly engine: Pick<Engine, 'storage'> } | undefined;
  readonly sessionStore: Pick<SessionStore, 'load'> | undefined;
  readonly kv: ConditionalTextValueStore | undefined;
}

/** A schedule that isn't cancelled, and whether Bureau holds it for its chat. */
export interface ScheduleChatHold {
  readonly status: 'active' | 'paused';
  readonly revision: number;
  readonly held: boolean;
  /** The condition that the engine's state of the schedule is the one read as a write lands. */
  readonly unchanged: ConditionalBatchCondition;
  /** `undefined` for a schedule that runs a workflow, which has no chat. */
  readonly input: ScheduledAgentRunInput | undefined;
}

/** {@link ScheduleChatHold}, and why the schedule can't go on in its chat. */
export interface ScheduleChatReading extends ScheduleChatHold {
  /**
   * `undefined` when its fires can go on, for a schedule whose every fire is a fresh chat, and for
   * one that runs a workflow.
   */
  readonly cause: ScheduleChatCause | undefined;
}

/**
 * Reads schedule `scheduleId` without its chat, so it answers whatever became of the chat;
 * `undefined` when it isn't there or is cancelled. The state is read before the record: a write
 * that names the revision read, and lands, was decided on the record as it was at that revision.
 */
export async function readScheduleChatHold(
  engine: Pick<Engine, 'storage'>,
  scheduleId: string,
): Promise<ScheduleChatHold | undefined> {
  const key = KEYS.schedule(scheduleId);
  const bytes = await engine.storage.get(key);
  const state = bytes === null ? undefined : storedScheduleStateOf(bytes);
  if (bytes === null || state === undefined) return undefined;
  const { status, revision } = state;
  if (typeof revision !== 'number' || (status !== 'active' && status !== 'paused')) {
    return undefined;
  }
  // Only a paused schedule has a record, so an active one costs no second read.
  const record =
    status === 'paused' ? await engine.storage.get(scheduleChatHoldKey(scheduleId)) : null;
  return {
    status,
    revision,
    held: record !== null,
    unchanged: { key, expectedValue: bytes },
    input: workflowScheduleOwnerOf(state) === undefined ? storedAgentInputOf(state) : undefined,
  };
}

/** Reads schedule `scheduleId` and its chat; `undefined` when it isn't there or is cancelled. */
export async function readScheduleChat(
  stores: ScheduleChatStores,
  scheduleId: string,
): Promise<ScheduleChatReading | undefined> {
  if (stores.durable === undefined) return undefined;
  const hold = await readScheduleChatHold(stores.durable.engine, scheduleId);
  if (hold === undefined) return undefined;
  const { input } = hold;
  if (input?.sessionId === undefined) return { ...hold, cause: undefined };
  const cause = scheduleChatCause(
    input,
    await stores.sessionStore?.load(input.sessionId),
    stores.kv === undefined ? undefined : await readContextTombstone(stores.kv, input.sessionId),
  );
  return { ...hold, cause };
}
