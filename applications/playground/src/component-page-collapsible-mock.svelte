<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    trigger = '',
    children,
    open = $bindable(false),
    onOpenChange,
  }: {
    trigger?: string;
    children?: Snippet;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
  } = $props();
</script>

<div>
  <button
    type="button"
    aria-expanded={open}
    onclick={() => {
      open = !open;
      onOpenChange?.(open);
    }}>{trigger}</button
  >
  {#if open && children !== undefined}{@render children()}{/if}
</div>
