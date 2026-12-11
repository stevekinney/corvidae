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
import { parkedHumanWait } from '@lostgradient/operative/human-wait-parks';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import {
  continuesAfterDecision,
  decidedLine,
  deniedApprovalRailOutcome,
  type DecisionContext,
} from './approval-decision-words.ts';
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
        // Said once, as the step's end state: its badge, never also its line.
        facts.statusLabel = CHAT_COPY.tools.noLongerWaiting;
        facts.resultLine = '';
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
    case 'denied': {
      // A refusal the run reported as an error result is a denial, not a failure. The reason is
      // the receipt's to say; only a refund whose stopped effect the durable record proves gets a
      // compact rail outcome.
      facts.status = 'denied';
      facts.resultLine = deniedApprovalRailOutcome(entry) ?? '';
      // The durable decision carries who decided and when. A generic refusal has no record, so it
      // retains Cinder's neutral "Denied" label without inventing an actor or time.
      const statusLabel = decidedLine(entry, context.decisions);
      if (statusLabel !== undefined) facts.statusLabel = statusLabel;
      break;
    }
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
      // A question the run parked on is still waiting on the person: Chat reads it answered once
      // the person has answered here.
      if (parkedHumanWait({ toolName: entry.name, result: entry.result }) !== undefined) {
        facts.status = 'waiting-input';
        // Its result is the park's own record, never a line a person reads.
        facts.resultLine = '';
      }
      // A call decided in Reviews whose continuing run is going reads as approved and resuming:
      // it has not finished, so it has no time to say.
      if (entry.decision !== undefined && continuesAfterDecision(entry, context.decisions)) {
        facts.status = 'approved';
        delete facts.durationMilliseconds;
        // The resumed run began at the decision: elapsed time counts from there, not the wait.
        facts.startedAt = entry.decision.decidedAt;
      }
      break;
    default:
      break;
  }
  return facts;
}

/**
 * Whether an approval's action cannot be undone: the Bureau's word where it gave one, and
 * otherwise what the tool's own class says, as the card said before it was Chat's. A tool the
 * Bureau classes dangerous is irreversible; any other tool, with no word, is not known to be.
 */
export function approvalIrreversible(
  said: boolean | undefined,
  entry: ToolCallEntry | undefined,
): boolean | undefined {
  if (said !== undefined) return said;
  return entry?.tier === 'dangerous' ? true : undefined;
}

/** A string or number argument of a call, as text, or `undefined` when it has none under that key. */
function argumentText(argumentsValue: unknown, key: string): string | undefined {
  if (
    typeof argumentsValue !== 'object' ||
    argumentsValue === null ||
    !Object.hasOwn(argumentsValue, key)
  ) {
    return undefined;
  }
  const value: unknown = Reflect.get(argumentsValue, key);
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** The reason the agent gave in its arguments, which the card offers as why it asks. */
export function approvalReason(entry: ToolCallEntry | undefined): string | undefined {
  return argumentText(entry?.arguments, 'reason');
}

/**
 * The input a card lists as raw rows, once its facts name the target and the amount in dollars:
 * the order, the cents the amount was made from, and the reason (offered as why) are the same
 * facts again, so they are left out of the rows.
 */
export function withoutNamedFacts(argumentsValue: unknown, factsAreNamed: boolean): unknown {
  if (
    !factsAreNamed ||
    typeof argumentsValue !== 'object' ||
    argumentsValue === null ||
    Array.isArray(argumentsValue)
  ) {
    return argumentsValue;
  }
  const named = new Set(['cents', 'amount', 'orderId', 'reason']);
  return Object.fromEntries(Object.entries(argumentsValue).filter(([key]) => !named.has(key)));
}

/**
 * An identifier: any text that holds a UUID, whole or behind a prefix ("run-16-…"), or the cut a
 * UUID's first group leaves.
 */
const IDENTIFIER_PATTERN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|^[0-9a-f]{8}$/i;

/**
 * What a call acted on, in words a person reads: its key input, else its order, never either when
 * it is an identifier.
 */
function humanSubject(entry: ToolCallEntry | undefined): string | undefined {
  if (entry === undefined) return undefined;
  return [entry.input?.trim(), argumentText(entry.arguments, 'orderId')].find(
    (subject) => subject !== undefined && subject !== '' && !IDENTIFIER_PATTERN.test(subject),
  );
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
  // The amount is the cents made into dollars, or a dollar amount the call was given as text
  // ("$27.25"), whichever shape the tool's arguments take.
  const written = argumentText(entry.arguments, 'amount');
  const amount =
    typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0
      ? dollars.format(cents / 100)
      : written !== undefined && /^\$?\d[\d,]*(\.\d{1,2})?$/.test(written)
        ? dollars.format(Number(written.replace(/[$,]/g, '')))
        : undefined;
  // An action the page cannot name lists no facts: its input rows say what it was given.
  if (amount === undefined) return { facts: [] };
  // The target is what the call acted on, by the tool's own argument for it (the order), said as
  // a person reads it ("order 4471"), and otherwise the call's key input.
  const order = argumentText(entry.arguments, 'orderId');
  // (The key input is never the amount itself: that is the Amount fact, not a target.)
  const target =
    order !== undefined
      ? /^order\b/i.test(order)
        ? order
        : `order ${order}`
      : entry.input === undefined ||
          entry.input === '' ||
          entry.input === String(cents) ||
          entry.input === written
        ? undefined
        : entry.input;
  const facts: ApprovalFact[] = [
    { label: 'Tool', value: entry.title ?? entry.name },
    ...(target === undefined ? [] : [{ label: 'Target', value: target }]),
    { label: 'Amount', value: amount },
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
  /** Whether the call was approved elsewhere and its run is resuming: it has not finished. */
  resuming = false,
): ToolCallPresentation {
  const name = entry?.title ?? toolDisplayName(call.name, tools.get(call.name)?.title);
  // An identifier is never a person's subject, whole or cut: the call's own order stands in its
  // place, and with none the tool's name stands alone.
  const input = humanSubject(entry);
  const subject = input === undefined ? name : `${name} ${input}`;
  if (entry?.state === 'failed') {
    return { verb: CHAT_COPY.tools.use, detail: subject, tense: 'failed' };
  }
  // A call under way, waiting on a person, or approved and resuming is worded in the present
  // tense. A call nobody can answer any more, refused, expired or interrupted never ran: it is
  // "asked for", not "used". Anything else that ended is in the past.
  const lapsed = entry?.state === 'needs-you' && entry.lapsed === true;
  const underway =
    entry === undefined
      ? result === undefined
      : !lapsed &&
        (entry.state === 'running' ||
          entry.state === 'needs-you' ||
          resuming ||
          parkedHumanWait({ toolName: entry.name, result: entry.result }) !== undefined);
  if (underway) return { verb: CHAT_COPY.tools.using, detail: subject, tense: 'present' };
  const neverRan =
    lapsed ||
    entry?.state === 'denied' ||
    entry?.state === 'expired' ||
    entry?.state === 'interrupted';
  return {
    verb: neverRan ? CHAT_COPY.tools.askedFor : CHAT_COPY.tools.used,
    detail: subject,
    tense: 'past',
  };
}
