<script lang="ts" module>
  /** One part of what fills the window, such as the instructions or the messages. */
  export type ChatContextCategory = {
    /** A stable key for the part. */
    readonly id: string;
    /** The part's name as a person reads it. */
    readonly label: string;
    /** The tokens the part holds, estimated. */
    readonly tokens: number;
  };

  /** What a host knows of the window the next prompt would fill. */
  export type ChatContextReport = {
    /** The tokens the next prompt would send, estimated. */
    readonly usedTokens: number;
    /** The window of the model that would answer; `null` when that model is not known. */
    readonly maxTokens: number | null;
    /** The count the provider reported for the latest step; `null` when it has not reported one. */
    readonly reportedTokens: number | null;
    /** What fills the window, one meter each. */
    readonly categories: readonly ChatContextCategory[];
  };

  /** The words the meter prints; a host translates them. Counts arrive already formatted. */
  export type ChatContextMeterLabels = {
    /** The accessible name of the popover that opens the breakdown. */
    readonly window: string;
    /** The trigger's accessible name; `percent` is `null` when the window is not known. */
    readonly trigger: (percent: number | null, used: string, max: string | null) => string;
    /** The first line of the breakdown. */
    readonly summary: (used: string, max: string | null) => string;
    /** The note saying the figure is an estimate. */
    readonly estimate: string;
    /** The line that gives the provider's own count. */
    readonly reported: (tokens: string) => string;
    /** The line shown while the provider has not reported a count. */
    readonly notReported: string;
    /** The accessible name of the list of parts. */
    readonly breakdown: string;
    /** A part's meter name. */
    readonly category: (name: string, tokens: string) => string;
    /** What stands where the meter would be when the report could not be read. */
    readonly unavailable: string;
    /** The bar's own name. */
    readonly barLabel: (percent: number | null, used: string) => string;
    /** The visible reading beside the bar. */
    readonly reading: (percent: number | null, used: string) => string;
    /** The tooltip: the tokens in use of the window, as short numbers. */
    readonly tooltip: (used: string, max: string | null) => string;
  };

  /** The English words of the meter. */
  export const DEFAULT_CONTEXT_METER_LABELS: ChatContextMeterLabels = {
    window: 'Context window',
    trigger: (percent, used, max) =>
      percent === null || max === null
        ? `Context window: about ${used} tokens in use, window size unknown. Opens the breakdown`
        : `Context window: ${String(percent)}% used, about ${used} of ${max} tokens. Opens the breakdown`,
    summary: (used, max) =>
      max === null
        ? `About ${used} tokens, in a window of unknown size.`
        : `About ${used} of ${max} tokens.`,
    estimate: 'An estimate of the next prompt this chat would send.',
    reported: (tokens) => `The provider counted ${tokens} input tokens for the latest step.`,
    notReported: 'The provider has not reported a count for this chat yet.',
    breakdown: 'What fills it',
    category: (name, tokens) => `${name}: ${tokens} tokens`,
    unavailable: 'Context window unavailable',
    barLabel: (percent, used) =>
      percent === null ? `Context ${used} tokens` : `Context ${String(percent)}%`,
    reading: (percent, used) => (percent === null ? `${used} tokens` : `${String(percent)}%`),
    tooltip: (used, max) => (max === null ? `About ${used} tokens` : `${used} of ${max} tokens`),
  };

  /** Props for the ChatContextMeter component. */
  export type ChatContextMeterProps = {
    /** The report, `undefined` until it is read or when it could not be. */
    report: ChatContextReport | undefined;
    /** Whether the report could not be read. */
    failed?: boolean;
    /** The words the meter prints. Default English. */
    labels?: ChatContextMeterLabels;
  };
</script>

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
  <!-- A category's meter is drawn over the window, or over the estimate when the window is unknown. -->
  {@const scale = Math.max(use.max ?? 0, use.used, 1)}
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
