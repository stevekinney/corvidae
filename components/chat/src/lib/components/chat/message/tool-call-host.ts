/**
 * What a host knows of its tool calls and approvals beyond the messages (COR-2723): the facts the
 * transcript cannot carry, which Chat's one timeline and one approval card draw in place of a
 * host's own renderers. {@link Chat} offers one through Svelte context, so a call drawn in a group
 * and one drawn on a row of its own read the same facts.
 */
import type { ApprovalCardProps } from '@lostgradient/cinder';
import { getContext, setContext, type Snippet } from 'svelte';

import type { ToolCallPair } from '../conversation-model.ts';
import type { ToolCallRowStatus } from './tool-call-summary.ts';

/** What the host says of one call, each part replacing what Chat reads from the messages alone. */
export type ToolCallHostFacts = {
  /** The status the host reads the call at, where it knows more than the messages: a call a stopped run left unanswered is `interrupted`. */
  status?: ToolCallRowStatus | 'interrupted';
  /** The words after the arrow on the row, in place of the result's own line: what became of the call. */
  resultLine?: string;
  /** How long the call ran, in milliseconds, as the host's clock recorded it. */
  durationMilliseconds?: number;
  /** When the call started, in milliseconds since the Unix epoch, as the host's clock recorded it. */
  startedAt?: number;
  /** In an expanded group, put the time on its own call row. */
  inlineDuration?: boolean;
  /** Use the host's panel as the expanded row's output. */
  inlineOutput?: boolean;
  /** Where the call's answer lives, when it is a page: the row's line becomes a link there. */
  resultHref?: string;
  /** Whether a failed call can be retried now. `false` hides Retry this step on it; Copy error stays. Default: it can, when the host handles `onRetryStep`. */
  retry?: boolean;
  /**
   * Whether the call has something under its row that must stay in view, such as the panel the
   * host draws or a link to its answer: its group opens on it, as it does on a failure. A call
   * with a `resultHref` is always pinned.
   */
  pinned?: boolean;
  /** The host's own words for how the step stands, drawn in the place of the status word ("No longer waiting"). */
  statusLabel?: string;
  /** Whether choosing the call's row opens it through {@link ToolCallHost.onInspect}, in the host's own panel, in place of its row. */
  inspect?: boolean;
};

/** The card props a host sets on one approval, beyond what its action carries. */
export type ToolApprovalAppearance = Partial<
  Pick<
    ApprovalCardProps,
    | 'context'
    | 'actionRenderer'
    | 'consequence'
    | 'decidedAt'
    | 'decidedBy'
    | 'decidedIn'
    | 'decidedInHref'
    | 'decisionNote'
    | 'decisionNoteCaption'
    | 'disabledReason'
    | 'eyebrow'
    | 'failure'
    | 'footnote'
    | 'headingLevel'
    | 'inputLabel'
    | 'idempotencyKey'
    | 'expiresAt'
    | 'noteDescription'
    | 'noteInitiallyOpen'
    | 'notice'
    | 'operation'
    | 'outcomeLabel'
    | 'policyVersion'
    | 'question'
    | 'requestedAt'
    | 'rememberScope'
    | 'resolving'
    | 'source'
    | 'sourceHref'
    | 'sourceIn'
    | 'sourceInHref'
    | 'sourcePrefix'
    | 'tool'
    | 'toolPrefix'
    | 'view'
    | 'unavailableReason'
  >
> & {
  /** Reads the approval as one nobody can answer now: it keeps its question and `unavailableReason` and offers no decision. */
  unavailable?: boolean;
  /** Draws no card for the approval, pending or decided, as for a reader who may not see the decision. */
  hidden?: boolean;
  /** The tool's name for a person, which the card's words use in place of its connector name ("Allow Update ticket for …"). */
  toolLabel?: string;
};

/** The host's hooks into Chat's tool timeline and approvals. */
export type ToolCallHost = {
  /** The host's facts about a call, by its id. */
  facts?: ((toolCallId: string, pair?: ToolCallPair) => ToolCallHostFacts | undefined) | undefined;
  /**
   * How long the steps of a group took in all, in milliseconds, by the ids of its calls, when the
   * host reads the clock better than the sum of the steps: calls that ran together count once.
   * `undefined` leaves the sum.
   */
  groupDuration?: ((toolCallIds: readonly string[]) => number | undefined) | undefined;
  /** Called with a call's id when its row is chosen and its facts say `inspect`: the host opens the call in a panel of its own. */
  onInspect?: ((toolCallId: string) => void) | undefined;
  /** The call whose panel the host has open: its row reads as pressed. */
  inspectedId?: string | undefined;
  /** How the host words a time in milliseconds on the rows and the group's header. Default Cinder's: "1s", "400ms". */
  formatDuration?: ((milliseconds: number) => string) | undefined;
  /**
   * Draws the timeline for a reader rather than an operator: a step's connector slug is left out
   * of its row (the sentence names the tool), a status is a badge, an open group's header says
   * only its count and time (its steps say the rest), and a one-step group's time is said once.
   */
  restrained?: boolean | undefined;
  /**
   * The review control the host puts at the inline end of an approval card's decision controls
   * (a labelled "Review in deck", say): the id of the call, the commit that sends the chosen
   * decision, and whether the controls are off.
   */
  decisionReview?:
    | Snippet<
        [toolCallId: string, commit: (decision: 'approve' | 'deny') => void, disabled: boolean]
      >
    | undefined;
  /** Content under a finished call's row, such as a plugin's result panel. */
  panel?: Snippet<[ToolCallPair]> | undefined;
  /** The card props the host sets on the approval of a call, by its id. */
  approval?: ((toolCallId: string) => ToolApprovalAppearance | undefined) | undefined;
};

const TOOL_CALL_HOST = Symbol('chat-tool-call-host');

/** Offers a host's tool call hooks to everything Chat draws beneath it. `read` runs when a row needs it, so what it reads stays current. */
export function provideToolCallHost(read: () => ToolCallHost | undefined): void {
  setContext(TOOL_CALL_HOST, read);
}

/** Reads the host's tool call hooks. Call it in a derivation: it is `undefined` when Chat has none, as for a timeline drawn on its own. */
export function useToolCallHost(): () => ToolCallHost | undefined {
  return (
    getContext<(() => ToolCallHost | undefined) | undefined>(TOOL_CALL_HOST) ?? (() => undefined)
  );
}
