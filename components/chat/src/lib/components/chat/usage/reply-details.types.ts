/** The parts of what a reply's details say, already in the words a person reads. */
export type ChatReplyDetailsContent = {
  /**
   * The model that wrote the reply, by name; left out when the host recorded none. The reply's own
   * line may also name it, but a phone's line has no room, so the details always say it.
   */
  readonly model?: string | undefined;
  /** Why the reply ran on its model; left out when the host recorded no plan. */
  readonly why:
    | {
        readonly reason: string;
        readonly detail: string;
        readonly passedOver: readonly string[];
      }
    | undefined;
  /** What the model saw; left out when the host recorded no context. */
  readonly saw:
    | {
        readonly messages: string;
        readonly truncated: boolean;
        readonly sources: readonly string[];
      }
    | undefined;
  /** The tokens the reply's run used, one entry for each count it carried. */
  readonly usage: readonly { readonly kind: string; readonly tokens: string }[];
  /**
   * What the run cost, written as an amount. `undefined` when the run has no cost: a run nobody
   * priced is unknown, never free, so the line is left out and never says `$0.00`.
   */
  readonly cost: string | undefined;
  /**
   * Who the run billed, one entry for each source the host names, such as `Your API key`. Left out,
   * or empty, when the host recorded none.
   */
  readonly billingSources?: readonly string[] | undefined;
};

/** The words the reply details print; a host translates them. */
export type ChatReplyDetailsLabels = {
  /** The trigger's text and the popover's accessible name. */
  readonly action: string;
  /** The accessible name of the loading status. */
  readonly loading: string;
  /** Heading shown when the host fails to load the details. */
  readonly failedTitle: string;
  /** Guidance shown below the failure heading. */
  readonly failedDescription: string;
  /** The retry button's label. */
  readonly retry: string;
  /** Heading shown when the host recorded no reply details. */
  readonly emptyTitle: string;
  /** Explanation shown below the empty heading. */
  readonly emptyDescription: string;
  /** The label beside the model's name. */
  readonly model: string;
  /** Heading for the model selection rationale. */
  readonly why: string;
  /** Heading for model alternatives that were considered. */
  readonly passedOver: string;
  /** Heading for the context the model received. */
  readonly saw: string;
  /** Notice that older messages were omitted from the recorded context. */
  readonly truncated: string;
  /** Heading for sources in the recorded context. */
  readonly sources: string;
  /** Heading for token usage across the run. */
  readonly usage: string;
  /** Note explaining that the token usage covers every step. */
  readonly usageNote: string;
  /** The label beside the amount a run cost. */
  readonly cost: string;
  /** The label beside who the run billed. */
  readonly billingSource?: string | undefined;
};

/** The English words of the reply details. */
export const DEFAULT_REPLY_DETAILS_LABELS: ChatReplyDetailsLabels = {
  action: 'Reply details',
  loading: 'Reading the reply details',
  failedTitle: 'Reply details are unavailable',
  failedDescription: 'The host did not answer. Try again.',
  retry: 'Try again',
  emptyTitle: 'No details were recorded',
  emptyDescription: 'The host kept no model plan and no context for this reply.',
  model: 'Model',
  why: 'Why this model',
  passedOver: 'Passed over',
  saw: 'What the model saw',
  truncated: 'Older messages were left out to keep the record small.',
  sources: 'Sources',
  usage: 'What this run used',
  usageNote: 'Counted across every step of the run, not this reply alone.',
  cost: 'Cost',
  billingSource: 'Billing source',
};

/** Whether there is nothing to print: no plan, no context, no usage, no cost and no billing. */
export function isEmptyReplyDetails(content: ChatReplyDetailsContent): boolean {
  return (
    content.model === undefined &&
    content.why === undefined &&
    content.saw === undefined &&
    content.usage.length === 0 &&
    content.cost === undefined &&
    (content.billingSources?.length ?? 0) === 0
  );
}

/** Props for the ChatReplyDetails component. */
export type ChatReplyDetailsProps = {
  /** What to print. Read while `open`. */
  content: ChatReplyDetailsContent;
  /** Whether the popover is open. Bindable; the host reads the details when it opens. */
  open?: boolean;
  /** Whether the host is still reading the details. Shown as a skeleton while the popover is open. */
  pending?: boolean;
  /** Whether the host could not read the details. Shown as an error with a retry. */
  failed?: boolean;
  /** Extra props for the error state, such as the host's own advice and retry action. */
  failureProps?: { readonly remediation?: string; readonly onRetry?: () => void };
  /** Called when the person asks to read the details again. */
  onRetry?: () => void;
  /** The words the details print. Default English. */
  labels?: ChatReplyDetailsLabels;
};
