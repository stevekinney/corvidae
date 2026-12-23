<script lang="ts" module>
  export type {
    PermissionMatrixAxisItem,
    PermissionMatrixCellState,
    PermissionMatrixProps,
    PermissionMatrixSchemaProps,
    PermissionMatrixStateLabels,
  } from './permission-matrix.types.ts';
</script>

<script
  lang="ts"
  generics="TRow extends PermissionMatrixAxisItem = PermissionMatrixAxisItem, TColumn extends PermissionMatrixAxisItem = PermissionMatrixAxisItem"
>
  import Check from '@lucide/svelte/icons/check';
  import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
  import Minus from '@lucide/svelte/icons/minus';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { overflowShadow } from '@lostgradient/foundation/utilities/attachments.ts';

  import type {
    PermissionMatrixAxisItem,
    PermissionMatrixCellState,
    PermissionMatrixProps,
  } from './permission-matrix.types.ts';
  import './permission-matrix.css';

  let {
    label,
    description,
    rows,
    columns,
    getCellState,
    onCellClick,
    stateLabels,
    rowHeaderLabel = 'Scope',
    loading = false,
    class: customClassName,
    empty,
    loadingContent,
    id,
    ...rest
  }: PermissionMatrixProps<TRow, TColumn> = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const descriptionId = $derived(description ? `${rootId}-description` : undefined);
  const isEmpty = $derived(rows.length === 0 || columns.length === 0);

  const defaultStateLabels: Record<PermissionMatrixCellState, string> = {
    granted: 'granted',
    denied: 'denied',
    'not-applicable': 'not applicable',
  };

  const mergedStateLabels = $derived({
    ...defaultStateLabels,
    ...stateLabels,
  } satisfies Record<PermissionMatrixCellState, string>);

  function stateLabel(state: PermissionMatrixCellState): string {
    return mergedStateLabels[state];
  }

  function cellLabel(
    row: PermissionMatrixAxisItem,
    column: PermissionMatrixAxisItem,
    state: PermissionMatrixCellState,
  ): string {
    return `${row.label} × ${column.label}: ${stateLabel(state)}`;
  }
</script>

{#snippet stateToken(state: PermissionMatrixCellState)}
  <span class="cinder-permission-matrix__cell-token" aria-hidden="true">
    {#if state === 'granted'}
      <Check size={16} strokeWidth={2.25} />
    {:else if state === 'denied'}
      <LockKeyhole size={16} strokeWidth={2.25} />
    {:else}
      <Minus size={16} strokeWidth={2.25} />
    {/if}
  </span>
{/snippet}

<figure
  {...rest}
  id={rootId}
  class={classNames('cinder-permission-matrix', customClassName)}
  aria-label={label}
  aria-describedby={descriptionId}
>
  <figcaption class="cinder-permission-matrix__caption">{label}</figcaption>
  {#if description}
    <p id={descriptionId} class="cinder-permission-matrix__description">{description}</p>
  {/if}
  <div class="cinder-permission-matrix__viewport" data-cinder-loading={loading || undefined}>
    {#if loading}
      <div class="cinder-permission-matrix__state">
        {#if loadingContent}{@render loadingContent()}{:else}Loading matrix…{/if}
      </div>
    {:else if isEmpty}
      <div class="cinder-permission-matrix__state">
        {#if empty}{@render empty()}{:else}No matrix data{/if}
      </div>
    {:else}
      <div
        class="cinder-permission-matrix__scroll"
        data-cinder-scroll-container
        {@attach overflowShadow('inline')}
      >
        <table class="cinder-permission-matrix__table">
          <caption class="cinder-sr-only">{label}</caption>
          <thead>
            <tr>
              <th class="cinder-permission-matrix__corner" scope="col">{rowHeaderLabel}</th>
              {#each columns as column (column.id)}
                <th class="cinder-permission-matrix__column-header" scope="col">
                  {column.label}
                </th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each rows as row (row.id)}
              <tr>
                <th class="cinder-permission-matrix__row-header" scope="row">{row.label}</th>
                {#each columns as column (column.id)}
                  {const state = $derived(getCellState(row, column))}
                  {const accessibleLabel = $derived(cellLabel(row, column, state))}
                  {const visibleLabel = $derived(stateLabel(state))}
                  <td class="cinder-permission-matrix__cell" data-cinder-state={state}>
                    {#if onCellClick}
                      <button
                        type="button"
                        class="cinder-permission-matrix__cell-control"
                        aria-label={accessibleLabel}
                        data-cinder-row={row.id}
                        data-cinder-column={column.id}
                        data-cinder-state={state}
                        onclick={() => onCellClick(row, column, state)}
                      >
                        {@render stateToken(state)}
                        <span class="cinder-permission-matrix__cell-label">{visibleLabel}</span>
                      </button>
                    {:else}
                      <span
                        class="cinder-permission-matrix__cell-control"
                        aria-label={accessibleLabel}
                        data-cinder-row={row.id}
                        data-cinder-column={column.id}
                        data-cinder-state={state}
                      >
                        {@render stateToken(state)}
                        <span class="cinder-permission-matrix__cell-label">{visibleLabel}</span>
                      </span>
                    {/if}
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
  {#if !loading && !isEmpty}
    <!-- A narrow matrix draws each cell as its icon alone; this key names the three icons in words,
         so a dash is never mistaken for an empty cell. Every cell already carries its own name for
         assistive technology, so the key is drawn only (CSS shows it below 36rem). -->
    <ul class="cinder-permission-matrix__key" aria-hidden="true">
      {#each ['granted', 'denied', 'not-applicable'] as const as state (state)}
        <li class="cinder-permission-matrix__key-item" data-cinder-state={state}>
          {@render stateToken(state)}
          <span>{stateLabel(state)}</span>
        </li>
      {/each}
    </ul>
  {/if}
</figure>
