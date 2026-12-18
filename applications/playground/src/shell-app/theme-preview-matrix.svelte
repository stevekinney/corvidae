<script lang="ts">
  /*
   * Every variant of one component at every size, and each state a prop can set (UX audit B13),
   * drawn from the component itself with the props its schema lists, so a size or state token
   * has somewhere to land that the examples may not show. Hover and focus are not props: the
   * hint says to point at a cell or Tab to it, rather than restyling one to look hovered.
   */
  import type { Component } from 'svelte';

  import type { ComponentMatrix } from '../component-matrix-axes.ts';
  import { loadPreviewComponent } from './theme-preview-examples.ts';
  import {
    cellProps,
    cellWords,
    matrixCells,
    valueWords,
    type MatrixCell,
  } from './theme-preview-matrix-cells.ts';

  type Props = {
    name: string;
    matrix: ComponentMatrix;
    /** Prefix for the ids the cells mount, unique on the page. */
    prefix: string;
  };
  let { name, matrix, prefix }: Props = $props();

  const loading = $derived(loadPreviewComponent(name));
  const rowValues = $derived<readonly (string | null)[]>(matrix.rows?.values ?? [null]);
  const columnValues = $derived<readonly (string | null)[]>(matrix.columns?.values ?? [null]);
  const propsFor = (cell: MatrixCell): Record<string, unknown> =>
    cellProps(matrix, name, prefix, cell);
  // The same cells the mount test draws: one per state, at the initial row and column.
  const stateCells = $derived(matrixCells(matrix).filter((cell) => cell.state !== null));
  /*
   * On a phone the larger sizes run past the edge and the grid scrolls sideways. A fade cannot
   * say so here, since the cells at that edge take focus, so the hint says it in words.
   */
  let boxWidth = $state(0);
  let tableWidth = $state(0);
  const scrolls = $derived(tableWidth > boxWidth + 1);
  /*
   * Chromium leaves a focused cell that is partly or wholly past the scroll box where it is, ring
   * and all, so a Tab into the larger sizes brings the cell into view, its ring clear of the edge
   * (the scroll padding).
   */
  function reveal(event: FocusEvent): void {
    if (event.target instanceof HTMLElement)
      event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
</script>

<section class="matrix" aria-labelledby={`${prefix}-title`} data-testid="component-matrix">
  <h2 class="matrix__title" id={`${prefix}-title`}>Every variant and size</h2>
  <p class="matrix__hint">
    Point at one, or move to it with Tab, to see its hover and focus colors.{scrolls
      ? ' Scroll the grid sideways for the larger sizes.'
      : ''}
  </p>
  {#await loading then Drawn}
    {@const Cell = Drawn as Component<Record<string, unknown>>}
    <div class="matrix__scroll" bind:clientWidth={boxWidth} onfocusin={reveal}>
      <table class="matrix__table" bind:offsetWidth={tableWidth}>
        {#if matrix.columns !== null}
          <thead>
            <tr>
              {#if matrix.rows !== null}<td></td>{/if}
              {#each matrix.columns.values as column (column)}
                <th scope="col">{valueWords(column)}</th>
              {/each}
            </tr>
          </thead>
        {/if}
        <tbody>
          {#each rowValues as row (row)}
            <tr>
              {#if row !== null}<th scope="row">{valueWords(row)}</th>{/if}
              {#each columnValues as column (column)}
                <td data-cell={`${row ?? ''}/${column ?? ''}`}>
                  <svelte:boundary>
                    <Cell {...propsFor({ row, column, state: null })} />
                    {#snippet failed()}
                      <span class="matrix__problem">
                        {cellWords(name, { row, column, state: null })}: not drawn
                      </span>
                    {/snippet}
                  </svelte:boundary>
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if matrix.states.length > 0}
      <h3 class="matrix__title">States</h3>
      <ul class="matrix__states">
        {#each stateCells as cell (cell.state)}
          <li data-state={cell.state}>
            <svelte:boundary>
              <Cell {...propsFor(cell)} />
              {#snippet failed()}
                <span class="matrix__problem">{cellWords(name, cell)}: not drawn</span>
              {/snippet}
            </svelte:boundary>
          </li>
        {/each}
      </ul>
    {/if}
  {:catch}
    <p class="matrix__problem" role="alert">The {name} component could not be loaded.</p>
  {/await}
</section>

<style>
  .matrix {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-2);
    min-width: 0;
  }
  .matrix__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-muted);
  }
  .matrix__hint,
  .matrix__problem {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .matrix__scroll {
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    /* Room for a cell's focus ring inside the scroll box, handed back with the margin. */
    --_matrix-ring-room: calc(var(--cinder-ring-width) + max(var(--cinder-ring-offset), 1px));
    padding: var(--_matrix-ring-room);
    margin: calc(-1 * var(--_matrix-ring-room));
    scroll-padding-inline: var(--_matrix-ring-room);
  }
  .matrix__table {
    border-collapse: collapse;
  }
  /* A specimen grid, not data: no rules between rows, and each control on one line at its own
     width (the grid scrolls sideways on a phone instead of wrapping a label to fit). */
  .matrix__table :is(th, td) {
    border: 0;
    white-space: nowrap;
  }
  .matrix__table th {
    padding: var(--cinder-space-1) var(--cinder-space-3) var(--cinder-space-1) 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-normal);
    color: var(--cinder-text-muted);
    text-align: start;
    white-space: nowrap;
  }
  .matrix__table td {
    padding: var(--cinder-space-2) var(--cinder-space-3) var(--cinder-space-2) 0;
    vertical-align: middle;
  }
  .matrix__states {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-3);
    align-items: center;
    margin: 0;
    padding: 0;
    list-style: none;
  }
</style>
