<script lang="ts">
  /**
   * The chat's one context meter, for the composer's control row beside Send (the host passes it as
   * `composerActions`): a short bar and its percentage, with the tokens behind it in a tooltip, which
   * opens to what fills the window. A window the host does not know leaves the bar empty and reads
   * the token count, since there is no percentage to give. The panel splits the estimate by what
   * fills the window, one meter each, and adds the provider's own count for the latest step, which
   * lags the estimate by that step's reply.
   *
   * It is composed from Cinder's `Button`, `Meter`, `Popover` and `Tooltip`; the bar's track carries a
   * control's rule, so an empty window still reads as a meter in both themes.
   */
  import { Button, Meter, Popover, Tooltip } from '@lostgradient/cinder';
  import {
    DEFAULT_CONTEXT_METER_LABELS,
    type ChatContextMeterProps,
  } from './context-meter.types.ts';
  import {
    formatCompactTokens,
    formatTokens,
    WINDOW_DANGER_FRACTION,
    WINDOW_WARNING_FRACTION,
    windowUse,
  } from './context-window.ts';

  let {
    report,
    failed = false,
    labels = DEFAULT_CONTEXT_METER_LABELS,
  }: ChatContextMeterProps = $props();

  let open = $state(false);
</script>

{#if report !== undefined}
  {@const use = windowUse(report.usedTokens, report.maxTokens)}
  {@const used = formatTokens(use.used)}
  {@const max = use.max === null ? null : formatTokens(use.max)}
  {@const shortUsed = formatCompactTokens(use.used)}
  {@const shortMax = use.max === null ? null : formatCompactTokens(use.max)}
  <!-- A category's meter is drawn over the estimate in use, so the parts read against each other
       even when the window is far larger than the chat. -->
  {@const scale = Math.max(use.used, 1)}
  <Popover bind:open placement="top-end" label={labels.window} focusManagement="preserve">
    {#snippet trigger()}
      <Tooltip text={labels.tooltip(shortUsed, shortMax)} describe={false}>
        <Button
          variant="ghost"
          size="sm"
          class="cinder-chat-context-meter"
          aria-label={labels.trigger(use.percent, used, max)}
          data-tone={use.tone}
          onclick={() => (open = !open)}
        >
          <span class="cinder-chat-context-meter__bar" aria-hidden="true">
            <Meter
              size="sm"
              value={Math.round(use.drawn * 100)}
              low={WINDOW_WARNING_FRACTION * 100}
              high={WINDOW_DANGER_FRACTION * 100}
              optimum={0}
              ariaLabel={labels.barLabel(use.percent, shortUsed)}
            />
          </span>
          <span class="cinder-chat-context-meter__reading" aria-hidden="true"
            >{labels.reading(use.percent, shortUsed)}</span
          >
        </Button>
      </Tooltip>
    {/snippet}
    <div class="cinder-chat-context-window" data-testid="context-window">
      <p class="cinder-chat-context-window__summary">{labels.summary(used, max)}</p>
      <p class="cinder-chat-context-window__note">{labels.estimate}</p>
      <ul class="cinder-chat-context-window__categories" aria-label={labels.breakdown}>
        {#each report.categories as category (category.id)}
          {@const tokens = formatTokens(category.tokens)}
          <li class="cinder-chat-context-window__category" data-category={category.id}>
            <span class="cinder-chat-context-window__name">{category.label}</span>
            <span class="cinder-chat-context-window__tokens">{tokens}</span>
            <Meter
              size="sm"
              value={category.tokens}
              max={scale}
              ariaLabel={labels.category(category.label, tokens)}
            />
          </li>
        {/each}
      </ul>
      <p class="cinder-chat-context-window__note">
        {report.reportedTokens === null
          ? labels.notReported
          : labels.reported(formatTokens(report.reportedTokens))}
      </p>
    </div>
  </Popover>
{:else if failed}
  <span class="cinder-chat-context-meter__unavailable">{labels.unavailable}</span>
{/if}
