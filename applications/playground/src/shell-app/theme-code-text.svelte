<script lang="ts">
  /* A sentence with its code set in the code face: what sits between backticks, as in Markdown. */
  type Props = { text: string };
  let { text }: Props = $props();

  // Splitting on the pairs leaves the code at every odd place.
  const parts = $derived(text.split(/`([^`]+)`/));
</script>

{#each parts as part, index (index)}{#if index % 2 === 1}<code>{part}</code
    >{:else}{part}{/if}{/each}

<style>
  code {
    font-size: var(--cinder-text-code);
    overflow-wrap: anywhere;
  }
</style>
