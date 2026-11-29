<script lang="ts">
  import ImageCompare from './image-compare.svelte';

  let { initial = 0.5 }: { initial?: number } = $props();

  // The initial position seeds the binding once; ImageCompare then writes it.
  // svelte-ignore state_referenced_locally
  let position = $state(initial);
</script>

<ImageCompare
  mode="wipe"
  bind:position
  before={{ src: 'data:image/png;base64,', alt: 'Round 2 capture', label: 'Round 2' }}
  after={{ src: 'data:image/png;base64,', alt: 'Round 3 capture', label: 'Round 3' }}
/>
<output data-testid="bound-position">{position}</output>
