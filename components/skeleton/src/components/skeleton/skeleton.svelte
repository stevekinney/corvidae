<script lang="ts" module>
  export type { SkeletonProps, SkeletonStatusMarker, SkeletonVariant } from './skeleton.types.ts';
</script>

<script lang="ts">
  import { getContext, setContext, untrack, type Snippet } from 'svelte';

  import type { SkeletonProps } from './skeleton.types.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import TableBody from '@lostgradient/table/components/table-body/table-body.svelte';
  import TableCell from '@lostgradient/table/components/table-cell/table-cell.svelte';
  import TableHeaderCell from '@lostgradient/table/components/table-header-cell/table-header-cell.svelte';
  import TableHeader from '@lostgradient/table/components/table-header/table-header.svelte';
  import TableRow from '@lostgradient/table/components/table-row/table-row.svelte';
  import Table from '@lostgradient/table/components/table/table.svelte';
  import VisuallyHidden from '@lostgradient/visually-hidden/components/visually-hidden/visually-hidden.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import '@lostgradient/data-list/components/stacked-list-item/stacked-list-item.css';
  import '@lostgradient/grouped-list/components/grouped-list-item/grouped-list-item.css';
  import '@lostgradient/status-dot/components/status-dot/status-dot.css';
  import './skeleton.css';

  let {
    width,
    height,
    holds,
    radius,
    class: className,
    lines = 1,
    variant = 'row',
    rows = 3,
    columns = [],
    selectable = false,
    action = false,
    leading = false,
    leadingKind = 'icon',
    trailing = false,
    timed = false,
    divided = true,
    edged = true,
    timeColumn = 'fixed',
    chevronColumn = false,
    statusMarker = 'bar',
    statusColumn = true,
    framed = false,
    detailLine = false,
    dayBand = false,
    dayBandLabel,
    dayBandDetail,
    label,
    delay = 0,
    stillLoadingAfter,
    onCancel,
    stillLoadingLabel = 'Still loading. This is taking longer than usual.',
    cancelLabel = 'Cancel',
    holdsStatusLine = false,
    children,
  }: SkeletonProps = $props();

  /**
   * What a group with a "Still loading" line tells the placeholders inside its `children`: one of
   * them (`holdsStatusLine`) can take the line in its own place, so the line appears where that
   * placeholder was and nothing around it moves.
   */
  interface StatusPlace {
    readonly active: boolean;
    readonly stillLoading: boolean;
    readonly line: Snippet;
    claim(): () => void;
  }

  const STATUS_PLACE = 'cinder-skeleton-status-place';
  // Read before this skeleton provides its own, so a placeholder sees its group's.
  const statusHolder = untrack(() => holdsStatusLine)
    ? getContext<StatusPlace | undefined>(STATUS_PLACE)
    : undefined;
  /** How many placeholders inside have taken the line; while one has, the group draws none. */
  let statusClaims = $state(0);

  const MAXIMUM_LINES = 20;

  // The timers only ever turn these flags on. A prop change after they fire does not hide
  // the placeholder again: a skeleton that has appeared stays until its owner unmounts it.
  let delayElapsed = $state(false);
  let stillLoadingElapsed = $state(false);

  // A zero (or invalid) delay renders on the first pass, so server rendering and a skeleton
  // without timing props behave exactly as a plain block always has.
  const visible = $derived(!(delay > 0) || delayElapsed);
  // A non-numeric or non-finite threshold means "never", the same as omitting it.
  const stillLoadingThreshold = $derived(
    typeof stillLoadingAfter === 'number' && Number.isFinite(stillLoadingAfter)
      ? Math.max(0, stillLoadingAfter)
      : undefined,
  );
  const stillLoading = $derived(
    stillLoadingThreshold !== undefined && (stillLoadingThreshold === 0 || stillLoadingElapsed),
  );

  $effect(() => {
    const handles: ReturnType<typeof setTimeout>[] = [];
    if (delay > 0) {
      handles.push(
        setTimeout(() => {
          delayElapsed = true;
        }, delay),
      );
    }
    if (stillLoadingThreshold !== undefined && stillLoadingThreshold > 0) {
      handles.push(
        setTimeout(() => {
          stillLoadingElapsed = true;
        }, stillLoadingThreshold),
      );
    }
    return () => {
      for (const handle of handles) clearTimeout(handle);
    };
  });

  // Coerce + clamp at runtime: a consumer can pass 0, NaN, or a fraction despite `number`.
  const lineCount = $derived.by(() => {
    const whole = Math.trunc(Number(lines));
    return Number.isFinite(whole) ? Math.min(MAXIMUM_LINES, Math.max(1, whole)) : 1;
  });
  const SHAPES = new Set(['card', 'list', 'grouped', 'form', 'table']);
  const shape = $derived(SHAPES.has(variant) ? variant : 'row');
  const rowCount = $derived.by(() => {
    const whole = Math.trunc(Number(rows));
    return Number.isFinite(whole) ? Math.min(MAXIMUM_LINES, Math.max(1, whole)) : 3;
  });
  /** How many fields a form placeholder draws: `rows`, which defaults to 3 for a list, is 2 here unless it was set. */
  const formRows = $derived(rowCount);
  const grouped = $derived(
    lineCount > 1 ||
      shape !== 'row' ||
      stillLoadingThreshold !== undefined ||
      children !== undefined,
  );

  const style = $derived(
    [
      width !== undefined ? `width: ${width}` : null,
      height !== undefined ? `height: ${height}` : null,
      radius !== undefined ? `border-radius: ${radius}` : null,
    ]
      .filter((part): part is string => part !== null)
      .join('; '),
  );

  setContext<StatusPlace>(STATUS_PLACE, {
    get active() {
      return stillLoadingThreshold !== undefined;
    },
    get stillLoading() {
      return stillLoading;
    },
    line: statusLine,
    // Untracked: the placeholder claims from its own effect, which must not come to depend on
    // the count it changes.
    claim() {
      untrack(() => (statusClaims += 1));
      return () => {
        untrack(() => (statusClaims -= 1));
      };
    },
  });

  // A placeholder that holds its group's line tells the group, which then draws none of its own.
  $effect(() => (statusHolder?.active ? statusHolder.claim() : undefined));
</script>

<!-- The group's line, drawn by the placeholder that holds it: the same live region as the group's
     own, in the placeholder's place. -->
{#snippet statusLine()}
  <div class="cinder-skeleton-status" role="status">
    {#if stillLoading}
      <span class="cinder-skeleton-status-label">{stillLoadingLabel}</span>
      {#if onCancel}
        <Button variant="ghost" size="sm" label={cancelLabel} onclick={() => onCancel()} />
      {/if}
    {/if}
  </div>
{/snippet}

{#snippet stillLoadingStatus()}
  {#if stillLoadingThreshold !== undefined && statusClaims === 0}
    <div class="cinder-skeleton-status" role="status">
      {#if stillLoading}
        <span class="cinder-skeleton-status-label">{stillLoadingLabel}</span>
        {#if onCancel}
          <Button variant="ghost" size="sm" label={cancelLabel} onclick={() => onCancel()} />
        {/if}
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet singleBar(barClass: string | undefined)}
  <div
    class={classNames('cinder-skeleton', barClass)}
    data-cinder-holds={holds ? '' : undefined}
    aria-hidden="true"
    {style}
  >
    {#if holds}
      <div class="cinder-skeleton-held-content" aria-hidden="true" inert>
        {@render holds()}
      </div>
    {/if}
  </div>
{/snippet}

<!-- A grouped-list row's leading slot, in its own class and `leadingKind`, so its size and place are
     that row's. The block inside is the size of what the slot holds. -->
{#snippet leadingSlot()}
  <div class="cinder-grouped-list-item__leading" data-cinder-leading={leadingKind}>
    <div class="cinder-skeleton cinder-skeleton-leading-block"></div>
  </div>
{/snippet}

<!-- A time-led row is a GroupedListItem's own layout, in its own classes, with a bar where each
     piece of text goes, so its columns, its narrow form and its separator are that row's by
     construction. A zero-width space gives an element the line box its text would have. -->
{#snippet timedRow()}
  <div
    class={classNames(
      'cinder-grouped-list-item cinder-grouped-list-item--timed',
      chevronColumn && 'cinder-grouped-list-item--chevron-column',
    )}
  >
    {#if leading}{@render leadingSlot()}{/if}
    <div class="cinder-grouped-list-item__content">
      <div
        class="cinder-grouped-list-item__lead cinder-grouped-list-item__lead--timed"
        data-cinder-time-column={timeColumn === 'widest' ? 'widest' : undefined}
        data-cinder-beside={[
          leading && 'leading',
          action && (!leading || leadingKind === 'media') && 'action',
        ]
          .filter(Boolean)
          .join(' ') || undefined}
      >
        <span class="cinder-grouped-list-item__lead-window"
          >&#8203;<span class="cinder-skeleton cinder-skeleton-window-bar"></span></span
        >
        <span class="cinder-grouped-list-item__lead-caption"
          >&#8203;<span class="cinder-skeleton cinder-skeleton-caption-bar"></span></span
        >
      </div>
      <div class="cinder-grouped-list-item__heading">
        <div class="cinder-grouped-list-item__text">
          <div class="cinder-grouped-list-item__title">
            &#8203;<span class="cinder-skeleton cinder-skeleton-title-bar"></span>
          </div>
          <div class="cinder-grouped-list-item__subtitle">
            &#8203;<span class="cinder-skeleton cinder-skeleton-meta-bar"></span>
          </div>
        </div>
        {#if trailing}
          <div class="cinder-grouped-list-item__meta">
            <div class="cinder-grouped-list-item__trailing">
              <span class="cinder-skeleton cinder-skeleton-trailing-bar"></span>
            </div>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/snippet}

{#if shape === 'list' || shape === 'grouped'}
  <!-- The region is in the DOM from the first pass so its name is announced when the rows
       appear at the end of `delay`, not inserted together with its text. -->
  <div
    class={classNames('cinder-skeleton-group', className)}
    data-cinder-variant={shape}
    aria-busy={visible ? 'true' : undefined}
  >
    {#if label}
      <VisuallyHidden role="status">{visible ? label : ''}</VisuallyHidden>
    {/if}
    <!-- The status line leads the group: after a long wait it is read first, above the
         placeholders, never below a page of them out of view (COR-2329). -->
    {#if visible}
      {@render stillLoadingStatus()}
    {/if}
    {#if visible && shape === 'grouped'}
      <!-- A grouped list's rows: one rounded surface, separators inset at the text. -->
      <div
        class="cinder-skeleton-grouped"
        data-cinder-divided={divided ? undefined : 'false'}
        data-cinder-edged={edged ? undefined : 'false'}
        aria-hidden="true"
      >
        {#each { length: rowCount } as _, index (index)}
          {#if timed}
            {@render timedRow()}
          {:else}
            <div
              class={classNames(
                'cinder-skeleton-grouped-row',
                action && 'cinder-skeleton-grouped-row--action',
                leading && 'cinder-skeleton-grouped-row--leading',
              )}
            >
              {#if leading && leadingKind === 'icon'}
                <!-- The row's icon slot: the bars start where the row's text starts. -->
                <div class="cinder-skeleton-grouped-leading">
                  <div class="cinder-skeleton cinder-skeleton-icon-block"></div>
                </div>
              {:else if leading}
                {@render leadingSlot()}
              {/if}
              <div class="cinder-skeleton-grouped-content">
                <!-- Each bar sits in a line box of the text it stands for, so the row is as tall. -->
                <div class="cinder-skeleton-grouped-text">
                  <div class="cinder-skeleton-grouped-line cinder-skeleton-grouped-line--title">
                    <div class="cinder-skeleton cinder-skeleton-title-bar"></div>
                    {#if trailing}
                      <div
                        class={classNames(
                          'cinder-skeleton cinder-skeleton-trailing-bar',
                          chevronColumn && 'cinder-skeleton-trailing-bar--chevron-column',
                        )}
                      ></div>
                    {/if}
                  </div>
                  <div class="cinder-skeleton-grouped-line cinder-skeleton-grouped-line--subtitle">
                    <div class="cinder-skeleton cinder-skeleton-meta-bar"></div>
                  </div>
                </div>
                {#if action}
                  <div class="cinder-skeleton cinder-skeleton-action-bar"></div>
                {/if}
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {:else if visible}
      <div
        class="cinder-skeleton-list"
        data-cinder-framed={framed ? '' : undefined}
        aria-hidden="true"
      >
        {#if dayBandLabel?.trim()}
          <div class="cinder-skeleton-day-band cinder-group-label" data-cinder-day-band-text="">
            <span class="cinder-skeleton-day-label">{dayBandLabel}</span>
            {#if dayBandDetail?.trim()}
              <span class="cinder-skeleton-day-detail">{dayBandDetail}</span>
            {/if}
          </div>
        {:else if dayBand}
          <div class="cinder-skeleton-day-band">
            <div class="cinder-skeleton cinder-skeleton-day-bar"></div>
          </div>
        {/if}
        {#each { length: rowCount } as _, index (index)}
          <!-- The row is a two-line StackedListItem's own layout, in its own classes, with a bar
               where each piece of text goes, so it is as tall as the row it stands for by
               construction. A zero-width space gives a cell the line box its text would have. -->
          <div
            class={classNames(
              'cinder-skeleton-row cinder-stacked-list-item cinder-stacked-list-item--lines cinder-stacked-list-item--status-leading',
              statusColumn &&
                'cinder-stacked-list-item--status-column cinder-stacked-list-item--has-status',
              !statusColumn && 'cinder-stacked-list-item--has-leading',
            )}
            data-cinder-status-column={statusColumn ? undefined : 'none'}
          >
            <div class="cinder-stacked-list-item__layout">
              {#snippet marker()}
                <span class="cinder-status-dot" data-cinder-size="sm">
                  {#if statusMarker === 'dot'}
                    <span
                      class="cinder-status-dot__indicator cinder-skeleton cinder-skeleton-status-bar"
                      data-cinder-marker="dot"
                    ></span>
                    <span class="cinder-status-dot__label">&#8203;</span>
                  {:else}
                    <span class="cinder-status-dot__label"
                      >&#8203;<span class="cinder-skeleton cinder-skeleton-status-bar"></span></span
                    >
                  {/if}
                </span>
              {/snippet}
              {#if statusColumn}
                <div class="cinder-stacked-list-item__status cinder-skeleton-row-status">
                  {@render marker()}
                </div>
              {:else}
                <div class="cinder-stacked-list-item__leading cinder-skeleton-row-status">
                  {@render marker()}
                </div>
              {/if}
              <div class="cinder-stacked-list-item__body cinder-skeleton-row-text">
                <div class="cinder-stacked-list-item__title">
                  <span class="cinder-skeleton cinder-skeleton-title-bar"></span>
                </div>
                <div class="cinder-stacked-list-item__time cinder-skeleton-row-time">
                  <span>&#8203;<span class="cinder-skeleton cinder-skeleton-time-bar"></span></span>
                </div>
                <div class="cinder-stacked-list-item__line-two">
                  <div class="cinder-stacked-list-item__meta">
                    <span class="cinder-skeleton cinder-skeleton-meta-bar"></span>
                  </div>
                </div>
                {#if detailLine}
                  <div class="cinder-stacked-list-item__detail">
                    <span class="cinder-skeleton cinder-skeleton-meta-bar"></span>
                  </div>
                {/if}
              </div>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{:else if visible}
  {#if grouped}
    <div
      class={classNames('cinder-skeleton-group', className)}
      data-cinder-variant={children ? 'custom' : shape}
      aria-busy={children ? 'true' : undefined}
    >
      {#if label && (shape !== 'table' || children)}
        <VisuallyHidden role="status">{label}</VisuallyHidden>
      {/if}
      {@render stillLoadingStatus()}
      {#if children}
        {@render children()}
      {:else if shape === 'table'}
        <div role="status" aria-label={label || 'Loading table'}>
          <!-- Table's selection context is established when its rows mount. -->
          {#key selectable}
            <Table fit {selectable} scrollContainerProps={{ inert: true, tabindex: -1 }}>
              <TableHeader allSelected={false} someSelected={false} onSelectAll={() => {}}>
                <TableRow>
                  {#each columns as column, index (index)}
                    <TableHeaderCell
                      label={column.label}
                      align={column.align === 'end' ? 'right' : 'left'}
                      >{column.label}</TableHeaderCell
                    >
                  {/each}
                </TableRow>
              </TableHeader>
              <TableBody>
                {#each { length: rowCount } as _, row (row)}
                  <TableRow selectionDisabled>
                    {#each columns as column, index (index)}
                      <TableCell align={column.align === 'end' ? 'right' : 'left'}>
                        <span class="cinder-skeleton-table-line"
                          >&#8203;<span
                            class="cinder-skeleton cinder-skeleton-table-bar"
                            aria-hidden="true"
                          ></span></span
                        >
                      </TableCell>
                    {/each}
                  </TableRow>
                {/each}
              </TableBody>
            </Table>
          {/key}
        </div>
      {:else if shape === 'row' && lineCount === 1 && holds}
        {@render singleBar(undefined)}
      {:else}
        <div class="cinder-skeleton-lines" aria-hidden="true">
          {#if shape === 'card'}
            <div class="cinder-skeleton cinder-skeleton-heading"></div>
          {/if}
          {#if shape === 'form'}
            {#each { length: formRows } as _, index (index)}
              <div class="cinder-skeleton cinder-skeleton-field-label"></div>
              <div class="cinder-skeleton cinder-skeleton-field-control"></div>
            {/each}
          {/if}
          {#each { length: shape === 'form' ? 0 : lineCount } as _, index (index)}
            <div
              class="cinder-skeleton"
              data-cinder-last={index === lineCount - 1 && lineCount > 1 && width === undefined
                ? ''
                : undefined}
              {style}
            ></div>
          {/each}
        </div>
      {/if}
    </div>
  {:else if statusHolder?.active}
    <!-- The group's "Still loading" line takes this placeholder's place: a box this tall holds the
         bar, then the line in its stead, so nothing around it moves when the line appears. -->
    <div
      class="cinder-skeleton-status-place"
      style={height === undefined ? undefined : `block-size: ${height}`}
    >
      {@render statusHolder.line()}
      {@render singleBar(className)}
    </div>
  {:else}
    {@render singleBar(className)}
  {/if}
{/if}
