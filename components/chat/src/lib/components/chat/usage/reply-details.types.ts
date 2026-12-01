import type { ErrorStateProps } from '@lostgradient/cinder';

/** The parts of what a reply's details say, already in the words a person reads. */
export type ChatReplyDetailsContent = {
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
};

/** The words the reply details print; a host translates them. */
export type ChatReplyDetailsLabels = {
  /** The trigger's text and the popover's accessible name. */
  readonly action: string;
  /** The accessible name of the loading status. */
  readonly loading: string;
  readonly failedTitle: string;
  readonly failedDescription: string;
  /** The retry button's label. */
  readonly retry: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly why: string;
  readonly passedOver: string;
  readonly saw: string;
  readonly truncated: string;
  readonly sources: string;
  readonly usage: string;
  readonly usageNote: string;
  /** The label beside the amount a run cost. */
  readonly cost: string;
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
  why: 'Why this model',
  passedOver: 'Passed over',
  saw: 'What the model saw',
  truncated: 'Older messages were left out to keep the record small.',
  sources: 'Sources',
  usage: 'What this run used',
  usageNote: 'Counted across every step of the run, not this reply alone.',
  cost: 'Cost',
};

/** Whether there is nothing to print: no plan, no context, no usage and no cost. */
export function isEmptyReplyDetails(content: ChatReplyDetailsContent): boolean {
  return (
    content.why === undefined &&
    content.saw === undefined &&
    content.usage.length === 0 &&
    content.cost === undefined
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
  failureProps?: Partial<ErrorStateProps>;
  /** Called when the person asks to read the details again. */
  onRetry?: () => void;
  /** The words the details print. Default English. */
  labels?: ChatReplyDetailsLabels;
};
