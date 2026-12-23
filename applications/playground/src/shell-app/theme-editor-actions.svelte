<!--
  @component
  An editor's Apply row. In a column it sits where the editor puts it. In the phone's sheet it is
  the sheet's own footer: pinned over the sheet's content, it cut whatever scrolled beneath it.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  let {
    workbench,
    inSheet = false,
    children,
  }: {
    workbench: ThemeWorkbenchState;
    inSheet?: boolean | undefined;
    children: Snippet;
  } = $props();

  $effect.pre(() => {
    if (!inSheet) return;
    const actions = children;
    workbench.sheetActions = actions;
    return () => {
      // The next token's editor may have put its own row there already.
      if (workbench.sheetActions === actions) workbench.sheetActions = null;
    };
  });
</script>

{#if !inSheet}{@render children()}{/if}
