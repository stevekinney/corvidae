<script lang="ts" module>
  export type { TableRowProps, TableRowSelectionProps } from './table-row.types.ts';
</script>

<script lang="ts">
  import type { TableRowProps } from './table-row.types.ts';
  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';

  import {
    setTableRowColumnsContext,
    tryGetTableContext,
    tryGetTableHeaderSelectionContext,
    tryGetTableSectionContext,
  } from '../table/table.context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Checkbox from '@lostgradient/checkbox/components/checkbox/checkbox.svelte';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './table-row.css';

  let {
    class: className,
    children,
    current = false,
    attached = false,
    selected,
    onSelectedChange,
    selectionLabel,
    selectionDisabled,
    ...rest
  }: TableRowProps = $props();

  const table = tryGetTableContext();
  const selectionEnabled = table?.selectionEnabled ?? false;

  // Each Cinder cell in this row claims the next column position as it is created, as wide as its
  // span. After mount the cells read their place from the DOM, and re-read it whenever the row's
  // cells change (a keyed column moved, a conditional cell added), which bumps `cellsVersion`.
  let claimedColumns = 0;
  let cellsVersion = $state(0);
  // The row's card title (COR-2771), claimed by a cell as it is created so the server's HTML marks it.
  // A row header takes it from a plain cell that claimed it first, so the plain cell, which reads
  // `holdsTitle`, gives it up once the header exists. On the server the plain cell is written before
  // the header, so its mark stays in that HTML, and the card rules give a row header the title over
  // any plain cell that also carries the mark.
  // Raw, so the owner keeps its identity: a deep proxy would never equal the cell's own object.
  let titleClaim: { kind: 'header' | 'cell'; owner: object } | undefined = $state.raw();
  setTableRowColumnsContext({
    claimTitle: (kind, owner) => {
      const held = untrack(() => titleClaim);
      if (kind === 'header' ? held?.kind === 'header' : held !== undefined) return false;
      titleClaim = { kind, owner };
      return true;
    },
    holdsTitle: (owner) => titleClaim?.owner === owner,
    claimColumn: (span = 1) => {
      const position = claimedColumns;
      claimedColumns += Math.max(1, span);
      return position;
    },
    get version() {
      return cellsVersion;
    },
  });
  const watchCells: Attachment<HTMLTableRowElement> = (row) => {
    const observer = new MutationObserver(() => {
      cellsVersion += 1;
    });
    observer.observe(row, { childList: true });
    return () => observer.disconnect();
  };

  const section = tryGetTableSectionContext();
  const headerSelection = tryGetTableHeaderSelectionContext();

  // Validate body rows when selection is enabled. This is a one-time mount-time
  // guard, so the prop reads are untracked.
  // An attached row belongs to the row before it, which carries the pair's selection.
  if (selectionEnabled && section === 'body' && !untrack(() => attached)) {
    untrack(() => {
      const hasDisabled = selectionDisabled === true;
      if (!hasDisabled) {
        // All three must be present — reject partial trios.
        const hasSelected = selected !== undefined;
        const hasOnChange = onSelectedChange !== undefined;
        const hasLabel = selectionLabel !== undefined;
        if (!hasSelected || !hasOnChange || !hasLabel) {
          throw new Error(
            '[Cinder] TableRow: when Table.selectable is true, each body row must supply ' +
              'selected + onSelectedChange + selectionLabel together, or set selectionDisabled={true}. ' +
              `Missing: ${[!hasSelected && 'selected', !hasOnChange && 'onSelectedChange', !hasLabel && 'selectionLabel'].filter(Boolean).join(', ')}.`,
          );
        }
      }
    });
  }

  // Warn when a row is rendered directly under Table (no section context) with selection on.
  if (selectionEnabled && section === undefined) {
    devWarn(
      '[Cinder] TableRow: rendered outside TableHeader or TableBody while Table.selectable is true. ' +
        'The leading selection cell will not be rendered.',
    );
  }

  function handleSelectAllChange(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    headerSelection?.onSelectAll(input.checked);
  }

  function handleRowChange(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    onSelectedChange?.(input.checked);
  }

  const shouldRenderHeaderSelectionCell =
    selectionEnabled && section === 'header' && headerSelection !== undefined;

  if (shouldRenderHeaderSelectionCell) {
    headerSelection?.claimSelectionHeaderCell();
  }
</script>

<!-- A `fit` table's parts carry their table roles in the server's HTML (COR-2771); spread, since the
     role repeats the element's own. -->
<tr
  {...rest}
  {...table?.fit === true ? { role: 'row' } : {}}
  class={classNames('cinder-table__row', className)}
  aria-current={current ? 'true' : rest['aria-current']}
  data-cinder-current={current ? '' : undefined}
  data-cinder-selected={selected === true || rest['data-cinder-selected'] !== undefined
    ? ''
    : undefined}
  data-cinder-attached={attached ? '' : undefined}
  {@attach watchCells}
>
  {#if shouldRenderHeaderSelectionCell && headerSelection}
    <th scope="col" class="cinder-table__header-cell cinder-table__header-cell--selection">
      <!-- The Cinder Checkbox, so a selection box has the size, the corners, the hit area and the
           disabled look of every other box instead of the browser's own. -->
      <Checkbox
        class="cinder-table__selection-checkbox"
        checked={headerSelection.allSelected}
        indeterminate={headerSelection.someSelected && !headerSelection.allSelected}
        aria-label={headerSelection.selectAllLabel}
        onchange={handleSelectAllChange}
      />
    </th>
  {/if}
  {#if selectionEnabled && section === 'body'}
    {#if attached}
      <!-- The row before this one is the one selected; this cell only keeps the column. -->
      <td class="cinder-table__cell cinder-table__cell--selection"></td>
    {:else if selectionDisabled}
      <td
        class="cinder-table__cell cinder-table__cell--selection cinder-table__cell--selection-disabled"
      >
        <Checkbox
          class="cinder-table__selection-checkbox"
          disabled
          aria-label={selectionLabel ?? 'Selection not allowed for this row'}
        />
      </td>
    {:else}
      <td class="cinder-table__cell cinder-table__cell--selection">
        <span class="cinder-table__selection-hit">
          <Checkbox
            class="cinder-table__selection-checkbox"
            checked={selected ?? false}
            aria-label={selectionLabel}
            onchange={handleRowChange}
          />
        </span>
      </td>
    {/if}
  {/if}
  {@render children()}
</tr>
