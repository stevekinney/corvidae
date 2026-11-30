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
import type { ApprovalFact } from '@lostgradient/cinder';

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
      // A refusal the run reported as an error result is a denial, not a failure.
      facts.status = 'denied';
      facts.resultLine = entry.summary || CHAT_COPY.tools.denied;
      break;
    case 'failed':
      facts.retry = context.retryable === true;
      // A failed call opens in the page's panel, with its retry guidance and its guarded action.
      facts.inspect = true;
      break;
    case 'done':
      if (context.opensPanel === true) {
        facts.pinned = true;
        facts.inspect = true;
      }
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

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/**
 * What the page knows of the action an approval asks for, from the tool's own metadata (its name
 * for a person, its key input and the amounts its arguments declare): the facts the card lists
 * (Tool, Target, Amount) and, when the action has a name, the primary's words ("Refund $42.00").
 * Plain "Approve" stays the fallback for an action the page cannot name.
 */
export function approvalNaming(entry: ToolCallEntry | undefined): {
  readonly approveLabel?: string;
  readonly facts: ApprovalFact[];
} {
  if (entry === undefined) return { facts: [] };
  const cents: unknown =
    typeof entry.arguments === 'object' &&
    entry.arguments !== null &&
    Object.hasOwn(entry.arguments, 'cents')
      ? Reflect.get(entry.arguments, 'cents')
      : undefined;
  const amount =
    typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0
      ? dollars.format(cents / 100)
      : undefined;
  // An action the page cannot name lists no facts: its input rows say what it was given.
  if (amount === undefined) return { facts: [] };
  const facts: ApprovalFact[] = [
    { label: 'Tool', value: entry.title ?? entry.name },
    ...(entry.input === undefined || entry.input === ''
      ? []
      : [{ label: 'Target', value: entry.input }]),
    ...(amount === undefined ? [] : [{ label: 'Amount', value: amount }]),
  ];
  return {
    facts,
    ...(amount !== undefined && /refund/i.test(entry.name)
      ? { approveLabel: `Refund ${amount}` }
      : {}),
  };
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
