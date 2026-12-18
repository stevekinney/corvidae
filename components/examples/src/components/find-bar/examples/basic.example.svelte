<script lang="ts" module>
  export const title = 'Basic find bar';
  export const description =
    'A find-in-page control with match navigation: previous, next and close buttons appear when their handlers are passed.';
</script>

<script lang="ts">
  import { FindBar } from '@lostgradient/cinder';

  const matchCount = 4;
  let activeIndex = $state(1);
  let open = $state(true);
</script>

{#if open}
  <FindBar
    value="terminal"
    bind:activeIndex
    {matchCount}
    onPrevious={() => (activeIndex = (activeIndex + matchCount - 1) % matchCount)}
    onNext={() => (activeIndex = (activeIndex + 1) % matchCount)}
    onDismiss={() => (open = false)}
  />
{/if}
