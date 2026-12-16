<script lang="ts">
  /*
   * Hands the workbench's toast region to its state, so a panel deep in the editor can confirm
   * what it did without owning a region of its own. Mounted inside the region, because
   * `useToast` reads the region's context. It also withdraws an Undo toast once the
   * transaction it would undo is no longer the latest one on the active theme.
   */
  import { useToast } from '@lostgradient/cinder';

  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  let { workbench }: { workbench: ThemeWorkbenchState } = $props();

  const toast = useToast();

  $effect(() => {
    workbench.toaster = toast;
    return () => {
      if (workbench.toaster === toast) workbench.toaster = null;
    };
  });

  $effect(() => {
    const offer = workbench.undoOffer;
    if (offer === null || offer.isCurrent()) return;
    toast.dismiss(offer.toast);
    workbench.undoOffer = null;
  });
</script>
