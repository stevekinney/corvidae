<script lang="ts" module>
  export type {
    StatisticChange,
    StatisticChangeDirection,
    StatisticProps,
  } from './statistic.types.ts';
</script>

<script lang="ts">
  import Skeleton from '@lostgradient/skeleton/components/skeleton/skeleton.svelte';
  import {
    createAreaPath,
    createLinePath,
  } from '@lostgradient/chart/_internal/chart/chart-paths.ts';
  import { createLinearScale } from '@lostgradient/chart/_internal/chart/chart-scale.ts';
  import { resolveChartTheme } from '@lostgradient/chart/_internal/chart/chart-utilities.ts';
  import type { StatisticProps } from './statistic.types.ts';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { formatNumber } from '@lostgradient/foundation/utilities/format-number.ts';
  import './statistic.css';

  // $props.id() returns a framework-managed, SSR-stable id unique to this component
  // instance. Pass an explicit `id` prop to control the base when a specific value
  // is required (e.g. for testing or when a stable server-rendered id is needed).
  const generatedId = $props.id();

  let {
    label,
    value,
    attention = false,
    loading = false,
    loadingCaption = false,
    loadingValueWidth = '3rem',
    change,
    icon,
    caption,
    trend,
    aligned = false,
    theme,
    valueFormatOptions,
    valueLocale,
    class: customClassName,
    id,
    ...rest
  }: StatisticProps = $props();

  const localeContext = getLocaleContext();

  const stableId = $derived(id ?? generatedId);
  const labelId = $derived(`${stableId}-label`);
  const valueId = $derived(`${stableId}-value`);
  const captionId = $derived(`${stableId}-caption`);
  const hasCaption = $derived(!loading && caption !== undefined && caption.trim() !== '');

  // The trend is a 100 by 32 box stretched to its slot. The y range 28 to 4 keeps the stroke
  // off the edges; a flat series centres itself because the scale widens an empty domain.
  const trendPaths = $derived.by(() => {
    if (loading) return undefined;
    const usable = (trend ?? []).filter((point) => Number.isFinite(point));
    if (usable.length < 2) return undefined;
    const scale = createLinearScale([Math.min(...usable), Math.max(...usable)], [28, 4]);
    const points = usable.map((point, index) => ({
      x: (index / (usable.length - 1)) * 100,
      y: scale(point),
    }));
    // A flat series is a line, not a block: filling under a level line reads as a stray bar.
    const flat = Math.min(...usable) === Math.max(...usable);
    return { line: createLinePath(points), area: flat ? '' : createAreaPath(points, 32) };
  });

  const displayValue = $derived(
    typeof value === 'number'
      ? formatNumber(value, valueLocale ?? localeContext?.locale, valueFormatOptions)
      : value,
  );

  const arrowGlyph = $derived(
    change?.direction === 'up' ? '↑' : change?.direction === 'down' ? '↓' : '→',
  );

  const changeAccessibleText = $derived.by(() => {
    if (!change) return '';
    if (change.label) return change.label;
    const suffix = change.description ? ` ${change.description}` : '';
    if (change.direction === 'up') return `increased by ${change.value}${suffix}`;
    if (change.direction === 'down') return `decreased by ${change.value}${suffix}`;
    return `no change, ${change.value}${suffix}`;
  });

  /**
   * Statistic is page text, not chart glyphs, so it cannot take
   * `resolveChartTheme`'s unthemed defaults as-is: that returns
   * `currentColor` for `foreground` and `muted`, and this component writes
   * both as INLINE custom properties, so the `var(--_cinder-chart-*, …)`
   * fallbacks in `statistic.css` can never apply. An unthemed Statistic
   * therefore painted its label, icon, and change description at full text
   * colour — visually identical to the value, with the muted hierarchy gone.
   *
   * The chart components absorb the same `currentColor` default with a
   * compensating `opacity` on their tick labels; that is the wrong tool for
   * text, which has to clear the 4.5:1 AA floor rather than land wherever a
   * multiplier puts it.
   *
   * So the substitution is all-or-nothing on `theme`'s presence, NOT
   * per-field: with no theme at all, both colours come from the
   * contrast-tuned text tokens (restoring the pre-#1248 hierarchy); with any
   * theme, `resolveChartTheme` is used untouched so omitted fields still
   * inherit `currentColor` as the partial-theme contract documents. A
   * per-field fallback would put the app's `--cinder-text-muted` on a caller's
   * custom dark panel. A surface that colours its own text through an
   * ancestor and wants the Statistic to follow can say so explicitly with
   * `theme={{ foreground: 'currentColor', muted: 'currentColor' }}`.
   */
  const resolvedTheme = $derived(
    theme
      ? // A supplied theme — even a partial one — keeps `resolveChartTheme`'s
        // `currentColor` inheritance for the fields it omits, per the documented
        // partial-theme contract. Substituting the global text tokens here would
        // break exactly the case the contract exists for: a caller passing
        // `{ foreground: 'white', background: 'black' }` for a dark panel would
        // get the app's dark `--cinder-text-muted` label on that black surface.
        resolveChartTheme(theme)
      : {
          ...resolveChartTheme(undefined),
          foreground: 'var(--cinder-text-default)',
          muted: 'var(--cinder-text-muted)',
        },
  );
</script>

<div
  {...rest}
  {id}
  class={classNames('cinder-statistic', customClassName)}
  role="group"
  aria-labelledby={loading ? labelId : `${labelId} ${valueId}`}
  aria-busy={loading ? 'true' : undefined}
  aria-describedby={hasCaption ? captionId : undefined}
  data-cinder-has-icon={icon ? '' : undefined}
  data-cinder-has-trend={trendPaths ? '' : undefined}
  data-cinder-attention={attention ? '' : undefined}
  data-cinder-aligned={aligned ? '' : undefined}
  style:--_cinder-chart-foreground={resolvedTheme.foreground}
  style:--_cinder-chart-muted={resolvedTheme.muted}
  style:--_cinder-chart-background={resolvedTheme.background}
>
  {#if icon}
    <span class="cinder-statistic__icon" aria-hidden="true">{@render icon()}</span>
  {/if}
  <span id={labelId} class="cinder-statistic__label"
    >{label}{#if attention}<span class="cinder-statistic__attention" aria-hidden="true"
      ></span>{/if}</span
  >
  {#if loading}
    <span id={valueId} class="cinder-statistic__value cinder-statistic__value--loading">
      <Skeleton width={loadingValueWidth} height="0.8em" radius="var(--cinder-radius-md)" />
    </span>
  {:else}
    <span id={valueId} class="cinder-statistic__value">{displayValue}</span>
  {/if}
  {#if trendPaths}
    <span
      class="cinder-statistic__trend"
      aria-hidden="true"
      data-cinder-direction={change?.direction}
      data-cinder-sentiment={change ? (change.sentiment ?? 'neutral') : undefined}
    >
      <svg viewBox="0 0 100 32" preserveAspectRatio="none" focusable="false">
        {#if trendPaths.area}
          <path class="cinder-statistic__trend-area" d={trendPaths.area} />
        {/if}
        <path
          class="cinder-statistic__trend-line"
          d={trendPaths.line}
          fill="none"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    </span>
  {/if}
  {#if hasCaption}
    <span id={captionId} class="cinder-statistic__caption">{caption}</span>
  {:else if loading && loadingCaption}
    <!-- One line of the caption's own size and leading, so the loading tile is as tall as the loaded one. -->
    <span class="cinder-statistic__caption cinder-statistic__caption--loading">
      <Skeleton width="60%" height="0.8em" radius="var(--cinder-radius-md)" />
    </span>
  {/if}
  {#if change}
    <span
      class="cinder-statistic__change"
      data-cinder-direction={change.direction}
      data-cinder-sentiment={change.sentiment ?? 'neutral'}
    >
      <span class="cinder-sr-only">{changeAccessibleText}</span>
      <span class="cinder-statistic__change-icon" aria-hidden="true">{arrowGlyph}</span>
      <span class="cinder-statistic__change-value" aria-hidden="true">{change.value}</span>
      {#if change.description}
        <span class="cinder-statistic__change-description" aria-hidden="true"
          >{change.description}</span
        >
      {/if}
    </span>
  {/if}
</div>
