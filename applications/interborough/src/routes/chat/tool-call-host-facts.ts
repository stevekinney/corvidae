/**
 * What the page tells Chat's one tool timeline about a call (COR-2723): where the page reads the
 * call differently from its messages alone, the clock its time ran on, and where its answer lives.
 * Chat draws the rows, the group and the approvals; this says only what Chat cannot know, from the
 * page's own `ToolCallEntry` (`tool-activity.ts`).
 */
import type {
  ToolCall,
  ToolCallHostFacts,
  ToolCallPresentation,
  ToolResult,
} from '@lostgradient/chat';

import { CHAT_COPY } from '../../app/copy/chat.ts';
import { continuesAfterDecision, type DecisionContext } from './approval-decision-words.ts';
import {
  interruptedWords,
  toolDisplayName,
  type ToolCallEntry,
  type ToolInfo,
} from './tool-activity.ts';

/** What the page knows beside the entry itself. */
export type ToolCallFactsContext = {
  /** Who decided and where, for a call decided away from the chat. */
  readonly decisions: DecisionContext;
  /** When the page watched the call start, on the Bureau's clock, in epoch milliseconds. */
  readonly startedAt?: number | undefined;
  /** Whether Retry this step is offered for the call: it failed in the turn that can still be retried. */
  readonly retryable?: boolean | undefined;
  /** Whether the page draws a plugin's panel under the call, which keeps its group open on it. */
  readonly opensPanel?: boolean | undefined;
};

/** What the page tells Chat of one call. */
export function toolCallFacts(
  entry: ToolCallEntry,
  context: ToolCallFactsContext,
): ToolCallHostFacts {
  const facts: ToolCallHostFacts = {
    ...(entry.durationMilliseconds === undefined
      ? {}
      : { durationMilliseconds: entry.durationMilliseconds }),
    ...(context.startedAt === undefined ? {} : { startedAt: context.startedAt }),
  };
  switch (entry.state) {
    case 'needs-you':
      // An approval nothing waits on any more keeps its row in view, without a Waiting word.
      if (entry.lapsed === true) {
        facts.status = 'expired';
        facts.resultLine = CHAT_COPY.tools.noLongerWaiting;
      }
      break;
    case 'expired':
      facts.status = 'expired';
      facts.resultLine = CHAT_COPY.tools.expiredBeforeDecision;
      break;
    case 'interrupted':
      facts.status = 'interrupted';
      facts.resultLine = interruptedWords(entry);
      break;
    case 'denied':
      facts.resultLine = entry.summary || CHAT_COPY.tools.denied;
      break;
    case 'failed':
      facts.retry = context.retryable === true;
      break;
    case 'done':
      if (context.opensPanel === true) facts.pinned = true;
      if (entry.summary !== '') facts.resultLine = entry.summary;
      // A call whose answer is a page keeps its answer on the row, as a link.
      if (entry.resultHref !== undefined) facts.resultHref = entry.resultHref;
      // A call decided in Reviews whose continuing run is going reads as approved and resuming.
      if (entry.decision !== undefined && continuesAfterDecision(entry, context.decisions)) {
        facts.status = 'approved';
      }
      break;
    default:
      break;
  }
  return facts;
}

/**
 * The call's sentence on the timeline: the tool's name for a person and its key input, in the
 * tense the call is in. Chat puts the verb and the rest together as written.
 */
export function describeToolCall(
  call: ToolCall,
  result: ToolResult | undefined,
  entry: ToolCallEntry | undefined,
  tools: ReadonlyMap<string, ToolInfo>,
): ToolCallPresentation {
  const name = entry?.title ?? toolDisplayName(call.name, tools.get(call.name)?.title);
  const subject =
    entry?.input === undefined || entry.input === '' ? name : `${name} ${entry.input}`;
  if (entry?.state === 'failed') {
    return { verb: CHAT_COPY.tools.use, detail: subject, tense: 'failed' };
  }
  // A call under way, or waiting on a person, is worded in the present tense; one that ended any
  // other way (done, denied, expired, interrupted) in the past.
  const underway =
    entry === undefined
      ? result === undefined
      : entry.state === 'running' || entry.state === 'needs-you';
  return underway
    ? { verb: CHAT_COPY.tools.using, detail: subject, tense: 'present' }
    : { verb: CHAT_COPY.tools.used, detail: subject, tense: 'past' };
}
