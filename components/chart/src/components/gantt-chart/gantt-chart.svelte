<script lang="ts" module>
  export type { GanttChartProps, GanttChartSchemaProps } from './gantt-chart.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import { ChartInteraction } from '../../_internal/chart/chart-interaction.svelte.ts';
  import { dataTableClass, type ChartTarget } from '../../_internal/chart/chart-model-utilities.ts';
  import {
    createGanttModel,
    GANTT_STATUS_LABELS,
    type GanttPlacedBar,
  } from '../../_internal/chart/gantt-model.ts';
  import { iconsBeside, ticksThatFit } from '../../_internal/chart/gantt-layout.ts';
  import ChartDataTable from '../_internal/chart-data-table.svelte';
  import ChartState from '../_chart-state/chart-state.svelte';
  import ChartTooltip from '../_internal/chart-tooltip.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import GanttStatusIcon from './_gantt-status-icon.svelte';
  import type { GanttChartProps } from './gantt-chart.types.ts';
  import './gantt-chart.css';

  let {
    label,
    description,
    rows,
    scale,
    timeZone = 'UTC',
    xAxis,
    loading = false,
    dataTableCaption,
    dataTableVisibility = 'screen-reader-only',
    tooltip = true,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: GanttChartProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);

  const interaction = new ChartInteraction();

  let rootElement = $state<HTMLElement>();
  let plotElement = $state<HTMLElement>();
  let plotHeight = $state(0);

  $effect(() => {
    if (!plotElement) return;
    return interaction.observeResize(plotElement);
  });

  // The server cannot know the reader's language, so it and the first client render write
  // American English, as `RelativeTime` does.
  const localeContext = getLocaleContext();
  let mounted = $state(false);
  $effect(() => {
    mounted = true;
  });
  const locale = $derived(localeContext?.locale ?? (mounted ? navigator.language : 'en-US'));

  const model = $derived(createGanttModel({ rows, scale, timeZone, xAxis, locale }));

  // A bar is placed by CSS, so its pixel position is read from the page when it is pointed at.
  const targets = $derived(
    model.bars.map((bar): ChartTarget => ({
      id: bar.targetId,
      seriesId: bar.targetId,
      seriesLabel: bar.label,
      xLabel: `${bar.startText} – ${bar.endText}`,
      valueLabel: bar.statusLabel,
      x: 0,
      y: 0,
      color: 'currentColor',
    })),
  );
  const geometry = $derived({
    plotWidth: interaction.measuredWidth,
    plotHeight,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
  });
  const hasDataTable = $derived(dataTableVisibility !== 'hidden');

  function placed(targetId: string, element: Element): ChartTarget | undefined {
    const target = targets.find((candidate) => candidate.id === targetId);
    if (!target || !plotElement) return target;
    const plot = plotElement.getBoundingClientRect();
    const bar = element.getBoundingClientRect();
    plotHeight = plot.height;
    return {
      ...target,
      x: bar.left + bar.width / 2 - plot.left,
      y: bar.top - plot.top,
      height: bar.height,
    };
  }

  /** Moves an active readout with its bar after new data or a new width, or closes it. */
  function replaced(active: ChartTarget | undefined): ChartTarget | undefined {
    const element = active
      ? plotElement?.querySelector(`[data-cinder-target-id="${CSS.escape(active.id)}"]`)
      : undefined;
    return element && !loading ? placed(active!.id, element) : undefined;
  }

  $effect(() => {
    void [targets, loading, interaction.measuredWidth];
    untrack(() => {
      interaction.pointerTarget = replaced(interaction.pointerTarget);
      interaction.focusedTarget = replaced(interaction.focusedTarget);
    });
  });

  // Once the script runs, what fits is measured. Before that, the rule below stands in.
  let layout = $state.raw<{ ticks: Set<number>; icons: Map<string, 'before' | 'after'> }>();

  $effect(() => {
    void interaction.measuredWidth;
    const plot = plotElement;
    const { rows: laidOut } = model;
    if (!mounted || loading || !plot) {
      layout = undefined;
      return;
    }
    let current = true;
    const measure = (): void => {
      if (!current) return;
      const labels = plot.querySelectorAll('.cinder-gantt-chart__tick > span');
      const track = plot.querySelector('.cinder-gantt-chart__track');
      layout = {
        ticks: ticksThatFit([...labels].map((span) => span.getBoundingClientRect())),
        icons: iconsBeside(laidOut, track?.getBoundingClientRect().width ?? 0),
      };
    };
    measure();
    // A web font that arrives later changes how wide the labels are.
    void document.fonts?.ready.then(measure);
    return () => (current = false);
  });

  /** The ticks a narrow chart leaves out before it is measured: all but the ends and the middle. */
  function minor(index: number): boolean {
    const last = model.ticks.length - 1;
    return index !== 0 && index !== last && index * 2 !== last;
  }

  function handleKeydown(event: KeyboardEvent): void {
    interaction.activateByKeyboard(event, rootElement!, targets, true);
    // Focusing the bar that already has focus fires no event, so it is placed again here.
    interaction.focusedTarget = replaced(interaction.focusedTarget);
  }
</script>

{#snippet bar(item: GanttPlacedBar)}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A bar takes focus so a keyboard reader reaches its times and tooltip; it does nothing when pressed, so it is an image, not a button.) -->
  <div
    class="cinder-gantt-chart__bar"
    data-cinder-status={item.status}
    data-cinder-lane={item.lane}
    data-cinder-instant={item.size === 0 ? '' : undefined}
    data-cinder-target-id={item.targetId}
    data-cinder-icon={layout?.icons.get(item.targetId)}
    style:--_cinder-gantt-start="{item.start}%"
    style:--_cinder-gantt-size="{item.size}%"
    style:--_cinder-gantt-lane={item.lane}
    role="img"
    tabindex="0"
    aria-label={`${item.label}, ${item.rowLabel}, ${item.startText} to ${item.endText}, ${item.statusLabel}`}
    aria-describedby={tooltip && interaction.activeTarget?.id === item.targetId
      ? `${rootId}-tooltip`
      : undefined}
    onfocus={(event) => (interaction.focusedTarget = placed(item.targetId, event.currentTarget))}
    onblur={() => (interaction.focusedTarget = undefined)}
    onkeydown={handleKeydown}
    onpointerenter={(event) =>
      (interaction.pointerTarget = placed(item.targetId, event.currentTarget))}
    onpointerleave={() => interaction.clearPointerTarget()}
  >
    <span class="cinder-gantt-chart__bar-icon"><GanttStatusIcon status={item.status} /></span>
  </div>
{/snippet}

<figure
  {...rest}
  bind:this={rootElement}
  id={rootId}
  class={classNames('cinder-gantt-chart', customClassName)}
  aria-label={label}
  aria-describedby={descriptionId}
  aria-busy={loading || undefined}
  data-cinder-scale={scale}
>
  {#if description}<p id={descriptionId} class="cinder-gantt-chart__description">
      {description}
    </p>{/if}
  {#if loading || model.empty}
    <div class="cinder-gantt-chart__state">
      {#if loading}
        <ChartState kind="loading" message="Loading chart…" content={loadingContent} />
      {:else}
        <ChartState kind="empty" message="No chart data" content={empty} />
      {/if}
    </div>
  {:else}
    <ul class="cinder-gantt-chart__legend" aria-label="Statuses">
      {#each model.statuses as status (status)}
        <li>
          <span class="cinder-gantt-chart__swatch" data-cinder-status={status}>
            <GanttStatusIcon {status} />
          </span>{GANTT_STATUS_LABELS.get(status)}
        </li>
      {/each}
    </ul>
    <div class="cinder-gantt-chart__plot" bind:this={plotElement}>
      {#each model.rows as row (row.id)}
        <div class="cinder-gantt-chart__row">
          <div class="cinder-gantt-chart__row-label">{row.label}</div>
          <div class="cinder-gantt-chart__track" style:--_cinder-gantt-lanes={row.laneCount}>
            {#each model.ticks as tick, index (tick.value)}
              <span
                class="cinder-gantt-chart__grid-line"
                data-cinder-minor={!mounted && minor(index) ? '' : undefined}
                data-cinder-hidden={layout && !layout.ticks.has(index) ? '' : undefined}
                style:--_cinder-gantt-start="{tick.position}%"
                aria-hidden="true"
              ></span>
            {/each}
            {#each row.bars as item (item.targetId)}
              {@render bar(item)}
            {/each}
          </div>
        </div>
      {/each}
      <div class="cinder-gantt-chart__row cinder-gantt-chart__axis">
        <div></div>
        <div>
          <div class="cinder-gantt-chart__ticks" aria-hidden="true">
            {#each model.ticks as tick, index (tick.value)}
              {const last = $derived(model.ticks.length - 1)}
              <!-- The label is isolated so a right-to-left page does not write "2 min" as
                   "min 2". -->
              <span
                class="cinder-gantt-chart__tick"
                data-cinder-edge={index === 0 ? 'start' : index === last ? 'end' : undefined}
                data-cinder-minor={!mounted && minor(index) ? '' : undefined}
                data-cinder-hidden={layout && !layout.ticks.has(index) ? '' : undefined}
                style:--_cinder-gantt-start="{tick.position}%"
                ><span><bdi>{tick.label}</bdi></span></span
              >
            {/each}
          </div>
          {#if xAxis?.label}<div class="cinder-gantt-chart__axis-title">{xAxis.label}</div>{/if}
        </div>
      </div>
      {#if tooltip}
        <ChartTooltip
          id={`${rootId}-tooltip`}
          target={interaction.activeTarget}
          {geometry}
          content={tooltip}
          pointerPassesThrough
          keepClearHeight={interaction.activeTarget?.height}
        />
      {/if}
    </div>
  {/if}
  {#if hasDataTable}
    <ChartDataTable
      caption={dataTableCaption ?? label}
      headers={['Bar', 'Row', 'Start', 'End', 'Status']}
      rows={model.bars.map((item) => ({
        id: item.targetId,
        header: item.label,
        cells: [item.rowLabel, item.startText, item.endText, item.statusLabel],
      }))}
      visibilityClass={dataTableClass(dataTableVisibility)}
    />
  {/if}
</figure>
