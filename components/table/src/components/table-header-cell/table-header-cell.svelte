<script lang="ts" module>
  export type { TableHeaderCellProps } from './table-header-cell.types.ts';
</script>

<script lang="ts">
  import type { Attachment } from 'svelte/attachments';
  import { untrack } from 'svelte';

  import type { TableHeaderCellProps } from './table-header-cell.types.ts';

  import { getTableContext, tryGetTableRowColumnsContext } from '../table/table.context.ts';
  import { columnOf, spanOf } from '../table/table-column.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './table-header-cell.css';

  let {
    column,
    sortable = false,
    scope = 'col',
    align: alignProp,
    sizing,
    hideBelow,
    showOnly,
    label,
    class: className,
    children,
    actions,
    ...rest
  }: TableHeaderCellProps = $props();

  const table = getTableContext();

  // The label reaches the server's HTML of every stacked cell under this header, so an untyped
  // caller that leaves it out fails here rather than shipping a stacked table with no labels.
  if (typeof untrack(() => label) !== 'string') {
    throw new Error(
      'Table.HeaderCell requires a label: the column name as text, or "" for a column with no name.',
    );
  }

  // A stacked `fit` table sorts from a control above its rows, whose row the server renders only
  // for a `sortable` table; without it the row arrives after hydration and pushes the rows down.
  if (untrack(() => sortable && !!column && table.fit === true && table.sortable !== true)) {
    devWarn(
      '[cinder/Table.HeaderCell] A sortable header cell in a `fit` Table needs `sortable` on the Table, so the first paint holds the place of its stacked sort control.',
    );
  }

  // Register column presentation before the body renders, then keep it current at the DOM position.
  const owner = {};
  const rowColumns = tryGetTableRowColumnsContext();
  // Claimed once, as the cell is created; later moves are read from the DOM.
  let columnPosition = $state(untrack(() => rowColumns?.claimColumn(spanOf(rest.colspan)) ?? -1));
  const columnHideBelow = $derived(spanOf(rest.colspan) === 1 ? hideBelow : undefined);
  const columnShowOnly = $derived(spanOf(rest.colspan) === 1 ? showOnly : undefined);
  const presentation = $derived(
    sizing === undefined && columnHideBelow === undefined && columnShowOnly === undefined
      ? undefined
      : { sizing, hideBelow: columnHideBelow, showOnly: columnShowOnly },
  );
  untrack(() => {
    if (presentation !== undefined)
      table.setColumnPresentation?.(columnPosition, presentation, owner);
    if (label !== undefined) table.setColumnLabel?.(columnPosition, label, owner);
  });
  $effect(() => {
    const position = columnPosition;
    table.setColumnPresentation?.(position, presentation, owner);
    return () => table.setColumnPresentation?.(position, undefined, owner);
  });
  // The column's label reaches its body cells the same way, so a stacked cell prints it from the
  // server's HTML on (COR-2771).
  $effect(() => {
    const position = columnPosition;
    const value = label;
    table.setColumnLabel?.(position, value, owner);
    return () => table.setColumnLabel?.(position, undefined, owner);
  });
  // A sortable column offers itself to the stacked sort control the same way: as the cell is
  // created, so the control's options are in place before its first effect runs.
  untrack(() => {
    if (sortable && column) table.setSortColumn?.(columnPosition, column, label, owner);
  });
  $effect(() => {
    const position = columnPosition;
    const key = sortable && column ? column : undefined;
    const name = label;
    table.setSortColumn?.(position, key, name, owner);
    return () => table.setSortColumn?.(position, undefined, name, owner);
  });
  // The position claimed at creation can be short of the DOM's, when the row holds a cell that
  // claims none (DataTable's selection cell). Once the cell knows its DOM position, the entries it
  // wrote at the claimed one are withdrawn, or they would be read as another column's.
  const claimedPosition = untrack(() => columnPosition);
  $effect(() => {
    if (columnPosition === claimedPosition) return;
    untrack(() => {
      table.setColumnPresentation?.(claimedPosition, undefined, owner);
      table.setColumnLabel?.(claimedPosition, undefined, owner);
      table.setSortColumn?.(claimedPosition, undefined, label, owner);
    });
  });
  // Re-read whenever the row's cells change, so a keyed column that moves takes its settings along.
  const placeColumn: Attachment<HTMLTableCellElement> = (cell) => {
    void rowColumns?.version;
    columnPosition = columnOf(cell);
  };

  // A column is only actually sortable when both `sortable` is set and a `column`
  // identifier is supplied — the inner <button> renders under that same guard.
  // Without it we would advertise a sortable-but-unsorted column to assistive
  // technology (`aria-sort="none"`, `data-cinder-sortable`) with no operable
  // control behind it.
  const align = $derived(
    alignProp ?? (rest.colspan ? undefined : table.columnAlign?.(columnPosition)) ?? 'left',
  );

  const isSortable = $derived(sortable && !!column);

  // aria-sort lives on the <th> per WAI-ARIA. The accessible name and
  // keyboard activation live on the inner <button> when sortable.
  const ariaSort = $derived(
    isSortable && table.sort?.column === column
      ? table.sort?.direction
      : isSortable
        ? 'none'
        : undefined,
  );
  const nextSortDescription = $derived(
    ariaSort === 'ascending' ? 'Activate to sort descending' : 'Activate to sort ascending',
  );
  const sortButtonDescriptionAttributes = $derived({
    'aria-description': nextSortDescription,
  });

  // With a link for the next direction, the header navigates and never sorts in place.
  const sortLink = $derived(
    isSortable && column
      ? table.sortLink?.(column, ariaSort === 'ascending' ? 'descending' : 'ascending')
      : undefined,
  );

  // A column that has any link never sorts in place: with none for the next direction, the header
  // keeps its name and caret and offers no control.
  const linked = $derived(
    isSortable && column
      ? (table.sortLink?.(column, 'ascending') ?? table.sortLink?.(column, 'descending')) !==
          undefined
      : false,
  );

  function handleClick(event: MouseEvent & { currentTarget: HTMLButtonElement }): void {
    if (!sortable || !column) return;
    table.onSortChange(column);
    // A sorted column at the edge of a scrolling table would leave its direction caret under the
    // scroll fade, so the header scrolls fully into view (its scroll margin clears the fade).
    event.currentTarget.closest('th')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }
</script>

<!-- A `fit` table's parts carry their table roles in the server's HTML (COR-2771). -->
<th
  {...rest}
  {...table.fit === true ? { role: 'columnheader' } : {}}
  {scope}
  class={classNames('cinder-table__header-cell', className)}
  data-cinder-align={align}
  data-cinder-sortable={isSortable || undefined}
  data-cinder-sizing={sizing}
  data-cinder-hide-below={columnHideBelow}
  data-cinder-show-only={columnShowOnly}
  data-cinder-label={label}
  aria-sort={ariaSort}
  {@attach placeColumn}
>
  <div class="cinder-table__header-content">
    {#snippet sortContent()}
      {@render children()}
      <span
        class="cinder-table__sort-indicator"
        aria-hidden="true"
        data-cinder-direction={ariaSort}
      >
        <svg
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <!--
              CIN-127: the two chevrons' flat ends sit 6 viewBox units apart, not 4.
              Round caps at stroke-width 2 grow each polyline by 1 unit past its
              endpoints, so a 4-unit endpoint gap left only 2 units of visible ink
              gap — about 1.5px at the 12px render size, which read as one smudge
              rather than two marks. 6 units leaves 4 units of gap (~3px).
              Ink now spans y=0..16, flush with the viewBox but inside it.
            -->
          <polyline class="cinder-table__sort-chevron-up" points="4 5 8 1 12 5" />
          <polyline class="cinder-table__sort-chevron-down" points="4 11 8 15 12 11" />
        </svg>
      </span>
    {/snippet}
    {#if sortLink}
      <a
        {...sortButtonDescriptionAttributes}
        class="cinder-table__sort-button"
        href={sortLink.href}
      >
        {@render sortContent()}
      </a>
    {:else if linked}
      {@render sortContent()}
    {:else if isSortable}
      <button
        {...sortButtonDescriptionAttributes}
        type="button"
        class="cinder-table__sort-button"
        onclick={handleClick}
      >
        {@render sortContent()}
      </button>
    {:else}
      {@render children()}
    {/if}
    {#if actions}
      <div class="cinder-table__header-actions">{@render actions()}</div>
    {/if}
  </div>
</th>
