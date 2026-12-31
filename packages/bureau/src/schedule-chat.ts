/**
 * COR-3729 — whether an agent schedule can go on in the chat its fires continue.
 *
 * A fire is refused when the chat was deleted, is archived, belongs to another agent, or isn't the
 * schedule owner's to find. The schedule is then held: Bureau pauses it and marks its stored input
 * `chatHold`, so it starts nothing until its owner has it continue in a new chat, or the chat can
 * take it again (an unarchive), which releases it. Why is never stored: it is read from the
 * schedule, the session and the record of the chat's deletion each time, so it cannot go stale.
 */
import {
  type AgentSession,
  type ScheduledAgentRunInput,
  type SessionStore,
  sessionArchivedAtOf,
} from '@lostgradient/operative';
import type { ConditionalTextValueStore } from '@lostgradient/storage';
import type { Engine } from '@lostgradient/weft';

import { BureauError } from './bureau-errors';
import { type ContextTombstone, readContextTombstone } from './context-tombstone';
import { ownerOrLocal } from './owner-of-record';
import { storedScheduleState } from './schedule-editor';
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

  constructor(scheduleId: string, cause: ScheduleChatCause) {
    super(
      `Schedule "${scheduleId}" can't run: ${CAUSE_SENTENCES[cause]}. Continue it in a new chat.`,
      'CONFLICT',
    );
    this.name = 'ScheduleChatUnavailableError';
    this.reason = cause;
  }
}

/** Whether Bureau holds the schedule of `input` for its chat. */
export function isHeldForChat(input: ScheduledAgentRunInput): boolean {
  return input.chatHold === true;
}

/** `input` without the mark of a hold for its chat. */
export function withoutChatHold(input: ScheduledAgentRunInput): ScheduledAgentRunInput {
  const { chatHold: _held, ...rest } = input;
  return rest;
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

/** An agent schedule that isn't cancelled, and why it can't go on in its chat. */
export interface ScheduleChatReading {
  readonly input: ScheduledAgentRunInput;
  readonly status: 'active' | 'paused';
  readonly revision: number;
  /** `undefined` when its fires can go on, and for a schedule whose every fire is a fresh chat. */
  readonly cause: ScheduleChatCause | undefined;
}

/** Reads schedule `scheduleId` and its chat; `undefined` when it isn't an agent schedule that can run. */
export async function readScheduleChat(
  stores: ScheduleChatStores,
  scheduleId: string,
): Promise<ScheduleChatReading | undefined> {
  if (stores.durable === undefined) return undefined;
  const state = await storedScheduleState(stores.durable.engine, scheduleId);
  if (state === undefined || workflowScheduleOwnerOf(state) !== undefined) return undefined;
  const input = storedAgentInputOf(state);
  const { status, revision } = state;
  if (
    input === undefined ||
    typeof revision !== 'number' ||
    (status !== 'active' && status !== 'paused')
  ) {
    return undefined;
  }
  const { sessionId } = input;
  const cause =
    sessionId === undefined
      ? undefined
      : scheduleChatCause(
          input,
          await stores.sessionStore?.load(sessionId),
          stores.kv === undefined ? undefined : await readContextTombstone(stores.kv, sessionId),
        );
  return { input, status, revision, cause };
}
