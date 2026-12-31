<script lang="ts">
  /**
   * The chat's one context meter, for the composer's control row beside Send (the host passes it as
   * `composerActions`): a short bar and its percentage, with the tokens behind it in a tooltip, which
   * opens to what fills the window. A window the host does not know leaves the bar empty and reads
   * the token count, since there is no percentage to give. The panel splits the estimate by what
   * fills the window and adds the provider's own count for the latest step, which
   * lags the estimate by that step's reply. The estimate is one segmented bar, a segment for each
   * category and then the free capacity, with a legend that names each part, its tokens and its
   * share, and a footer with what the chat's runs used in all and what that cost.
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
    windowParts,
    windowUse,
  } from './context-window.ts';
  import './chat-usage.css';

  let {
    report,
    failed = false,
    labels = DEFAULT_CONTEXT_METER_LABELS,
  }: ChatContextMeterProps = $props();

  let open = $state(false);
</script>

{#if report !== undefined}
  {const use = $derived(windowUse(report.usedTokens, report.maxTokens))}
  {const used = $derived(formatTokens(use.used))}
  {const max = $derived(use.max === null ? null : formatTokens(use.max))}
  {const shortUsed = $derived(formatCompactTokens(use.used))}
  {const shortMax = $derived(use.max === null ? null : formatCompactTokens(use.max))}
  <!-- One bar: each category in a chart series colour, then the capacity still free. -->
  {const parts = $derived(
    windowParts(report.categories, report.usedTokens, report.maxTokens, labels.free),
  )}
  <Popover lazy bind:open placement="top-end" label={labels.window} focusManagement="preserve">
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
      <div
        class="cinder-chat-context-window__bar"
        role="img"
        aria-label={labels.barDescription(
          parts.map((part) =>
            labels.category(
              part.label,
              formatTokens(part.tokens),
              labels.share(part.percent, part.tokens),
            ),
          ),
        )}
      >
        {#each parts as part (part.id)}
          {#if part.tokens > 0}
            <span
              class="cinder-chat-context-window__segment"
              data-series={part.series ?? 'free'}
              style:flex-grow={part.tokens}
            ></span>
          {/if}
        {/each}
      </div>
      <ul class="cinder-chat-context-window__legend" aria-label={labels.breakdown}>
        {#each parts as part (part.id)}
          <li class="cinder-chat-context-window__category" data-category={part.id}>
            <span
              class="cinder-chat-context-window__swatch"
              data-series={part.series ?? 'free'}
              aria-hidden="true"
            ></span>
            <span class="cinder-chat-context-window__name">{part.label}</span>
            <span class="cinder-chat-context-window__tokens">{formatTokens(part.tokens)}</span>
            <span class="cinder-chat-context-window__share"
              >{labels.share(part.percent, part.tokens)}</span
            >
          </li>
        {/each}
      </ul>
      <p class="cinder-chat-context-window__note">
        {report.reportedTokens === null
          ? labels.notReported
          : labels.reported(formatTokens(report.reportedTokens))}
      </p>
      {#if report.total !== undefined}
        <p class="cinder-chat-context-window__total" data-testid="context-window-total">
          {labels.total(formatTokens(report.total.tokens), report.total.cost)}
        </p>
      {/if}
    </div>
  </Popover>
{:else if failed}
  <span class="cinder-chat-context-meter__unavailable">{labels.unavailable}</span>
{/if}
