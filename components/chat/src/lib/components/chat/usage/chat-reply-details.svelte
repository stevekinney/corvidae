<script lang="ts" module>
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
    failureProps?: Record<string, unknown>;
    /** Called when the person asks to read the details again. */
    onRetry?: () => void;
    /** The words the details print. Default English. */
    labels?: ChatReplyDetailsLabels;
  };
</script>

<script lang="ts">
  /**
   * The popover on an agent's reply: why the reply ran on its model, what the model saw, and the
   * tokens and cost its run used. The host reads the details when the popover opens and hands them
   * in; a part with no source is left out, never estimated, and a run that was not priced has no cost
   * line, never "$0.00".
   */
  import {
    Button,
    ChevronDown,
    EmptyState,
    ErrorState,
    Popover,
    Skeleton,
  } from '@lostgradient/cinder';

  let {
    content,
    open = $bindable(false),
    pending = false,
    failed = false,
    failureProps = {},
    onRetry,
    labels = DEFAULT_REPLY_DETAILS_LABELS,
  }: ChatReplyDetailsProps = $props();
</script>

<Popover bind:open placement="bottom-start" label={labels.action} focusManagement="preserve">
  {#snippet trigger()}
    <Button
      type="button"
      class="chat-message-action-button cinder-chat-reply-details__trigger"
      size="xs"
      variant="ghost"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      {labels.action}
      <ChevronDown class="cinder-icon-xs" aria-hidden="true" />
    </Button>
  {/snippet}
  <div class="cinder-chat-reply-details" data-testid="reply-details">
    {#if pending && open}
      <div role="status" aria-busy="true" aria-label={labels.loading}>
        <Skeleton height="1.25rem" />
        <Skeleton height="1.25rem" />
      </div>
    {:else if failed}
      <ErrorState
        variant="flat"
        title={labels.failedTitle}
        description={labels.failedDescription}
        headingLevel={3}
        retryLabel={labels.retry}
        {...onRetry === undefined ? {} : { onRetry }}
        {...failureProps}
      />
    {:else if isEmptyReplyDetails(content)}
      <EmptyState
        kind="first-use"
        headingLevel={3}
        title={labels.emptyTitle}
        description={labels.emptyDescription}
      />
    {:else}
      {#if content.why !== undefined}
        <section class="cinder-chat-reply-details__part" data-part="why">
          <h3 class="cinder-chat-reply-details__heading">{labels.why}</h3>
          <p class="cinder-chat-reply-details__lead">{content.why.reason}</p>
          <p class="cinder-chat-reply-details__note">{content.why.detail}</p>
          {#if content.why.passedOver.length > 0}
            <h4 class="cinder-chat-reply-details__subheading">{labels.passedOver}</h4>
            <ul class="cinder-chat-reply-details__list">
              {#each content.why.passedOver as line (line)}
                <li>{line}</li>
              {/each}
            </ul>
          {/if}
        </section>
      {/if}
      {#if content.saw !== undefined}
        <section class="cinder-chat-reply-details__part" data-part="saw">
          <h3 class="cinder-chat-reply-details__heading">{labels.saw}</h3>
          <p class="cinder-chat-reply-details__lead">{content.saw.messages}</p>
          {#if content.saw.truncated}
            <p class="cinder-chat-reply-details__note">{labels.truncated}</p>
          {/if}
          {#if content.saw.sources.length > 0}
            <h4 class="cinder-chat-reply-details__subheading">{labels.sources}</h4>
            <ul class="cinder-chat-reply-details__list">
              {#each content.saw.sources as line (line)}
                <li>{line}</li>
              {/each}
            </ul>
          {/if}
        </section>
      {/if}
      {#if content.usage.length > 0 || content.cost !== undefined}
        <section class="cinder-chat-reply-details__part" data-part="usage">
          <h3 class="cinder-chat-reply-details__heading">{labels.usage}</h3>
          <dl class="cinder-chat-reply-details__usage">
            {#each content.usage as entry (entry.kind)}
              <dt>{entry.kind}</dt>
              <dd>{entry.tokens}</dd>
            {/each}
            {#if content.cost !== undefined}
              <dt>{labels.cost}</dt>
              <dd data-testid="reply-cost">{content.cost}</dd>
            {/if}
          </dl>
          <p class="cinder-chat-reply-details__note">{labels.usageNote}</p>
        </section>
      {/if}
    {/if}
  </div>
</Popover>
