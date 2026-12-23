<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  let {
    children,
    onclick,
    'aria-label': ariaLabel,
    'aria-pressed': ariaPressed,
  }: Pick<HTMLButtonAttributes, 'onclick' | 'aria-label' | 'aria-pressed'> & {
    children?: Snippet;
  } = $props();
</script>

<button type="button" aria-label={ariaLabel} aria-pressed={ariaPressed} {onclick}>
  {#if children !== undefined}
    {@render children()}
  {/if}
</button>
