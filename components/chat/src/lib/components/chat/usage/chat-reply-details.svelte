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
    Tooltip,
  } from '@lostgradient/cinder';
  import {
    DEFAULT_REPLY_DETAILS_LABELS,
    isEmptyReplyDetails,
    type ChatReplyDetailsProps,
  } from './reply-details.types.ts';
  import { watchGlyph } from '../message/fit-line-labels.ts';
  import './chat-usage.css';

  let {
    content,
    open = $bindable(false),
    pending = false,
    failed = false,
    failureProps = {},
    onRetry,
    labels = DEFAULT_REPLY_DETAILS_LABELS,
  }: ChatReplyDetailsProps = $props();

  /** Whether the line has given up the words, which is when the tooltip is offered. */
  let glyph = $state(false);
</script>

<Popover lazy bind:open placement="bottom-start" label={labels.action} focusManagement="preserve">
  {#snippet trigger()}
    <!-- A line that would wrap draws the chevron alone (`fitLineLabels` hides the words), and only
         then does the tooltip say what it opens; the accessible name stays the words. -->
    <Tooltip text={glyph ? labels.action : ''} placement="bottom" describe={false}>
      <Button
        {@attach watchGlyph('details', (value) => (glyph = value))}
        type="button"
        class="chat-message-action-button cinder-chat-reply-details__trigger"
        size="xs"
        variant="ghost"
        aria-label={labels.action}
        aria-expanded={open}
        onclick={() => (open = !open)}
      >
        <span class="cinder-chat-reply-details__label">{labels.action}</span>
        <ChevronDown class="cinder-icon-xs" aria-hidden="true" />
      </Button>
    </Tooltip>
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
      {#if content.model !== undefined}
        <section class="cinder-chat-reply-details__part" data-part="model">
          <dl class="cinder-chat-reply-details__usage">
            <dt>{labels.model}</dt>
            <dd>{content.model}</dd>
          </dl>
        </section>
      {/if}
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
      {const billingSources = $derived(content.billingSources ?? [])}
      {#if content.usage.length > 0 || content.cost !== undefined || billingSources.length > 0}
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
            {#if billingSources.length > 0}
              <dt>{labels.billingSource ?? DEFAULT_REPLY_DETAILS_LABELS.billingSource}</dt>
              {#each billingSources as source (source)}
                <dd>{source}</dd>
              {/each}
            {/if}
          </dl>
          <p class="cinder-chat-reply-details__note">{labels.usageNote}</p>
        </section>
      {/if}
    {/if}
  </div>
</Popover>
