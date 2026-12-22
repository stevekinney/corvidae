<script lang="ts">
  import { default as Rating } from '@lostgradient/rating/components/rating/index.ts';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-rating`);

  let score = $state(0);

  // Every state that draws a mark, opt-in by query so the default fixture and its baselines stay
  // as they are.
  const showMarks = new URLSearchParams(globalThis.location.search).has('marks');
</script>

<Rating id={fieldId} bind:value={score} label="Rate this article" />

{#if score > 0}
  <p class="margin-block-start-3 text-muted">
    You rated this {score} of 5.
  </p>
{/if}

{#if showMarks}
  <div data-testid="marks">
    <Rating id="mark-empty" label="Unset" value={0} count={1} />
    <Rating id="mark-full" label="Set" value={1} count={1} />
    <Rating id="mark-half" label="Half" value={0.5} count={1} precision="half" />
    <Rating id="mark-readonly" label="Read only" value={0.5} count={1} precision="half" readonly />
  </div>
{/if}
