<!--
  @component
  An editor's Apply row. In a column it sits where the editor puts it. In the phone's sheet it is
  the sheet's own footer: pinned over the sheet's content, it cut whatever scrolled beneath it.
  While a review is open (`review`), its own Apply is the only one: it takes the sheet's footer,
  and in a column the editor's row steps aside until the review closes.
-->
<script lang="ts" module>
  import { getContext, setContext, untrack } from 'svelte';

  import type { Snippet } from 'svelte';

  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Row = { actions: Snippet; review: boolean; inSheet: boolean };

  class Rows {
    list = $state.raw<readonly Row[]>([]);
  }

  const registry = new WeakMap<ThemeWorkbenchState, Rows>();

  function rowsOf(workbench: ThemeWorkbenchState): Rows {
    let rows = registry.get(workbench);
    if (rows === undefined) {
      rows = new Rows();
      registry.set(workbench, rows);
    }
    return rows;
  }

  /** The sheet's footer draws the open review's row, else the latest editor's. */
  function publish(workbench: ThemeWorkbenchState, rows: Rows): void {
    const sheet = rows.list.filter((row) => row.inSheet);
    workbench.sheetActions = (sheet.findLast((row) => row.review) ?? sheet.at(-1))?.actions ?? null;
  }

  /** Where a review deep inside an editor draws its Apply row. */
  export type ReviewHost = { readonly workbench: ThemeWorkbenchState; readonly inSheet: boolean };

  const REVIEW_HOST = Symbol('theme-review-host');
  export const setReviewHost = (host: ReviewHost): void => void setContext(REVIEW_HOST, host);
  export const useReviewHost = (): ReviewHost | undefined =>
    getContext<ReviewHost | undefined>(REVIEW_HOST);
</script>

<script lang="ts">
  let {
    workbench,
    inSheet = false,
    review = false,
    children,
  }: {
    workbench: ThemeWorkbenchState;
    inSheet?: boolean | undefined;
    review?: boolean;
    children: Snippet;
  } = $props();

  const rows = $derived(rowsOf(workbench));
  const covered = $derived(!review && rows.list.some((row) => row.review && !row.inSheet));

  $effect.pre(() => {
    const row: Row = { actions: children, review, inSheet };
    const owner = workbench;
    const store = rows;
    untrack(() => {
      store.list = [...store.list, row];
      publish(owner, store);
    });
    return () => {
      store.list = store.list.filter((entry) => entry !== row);
      publish(owner, store);
    };
  });
</script>

{#if !inSheet && !covered}{@render children()}{/if}
