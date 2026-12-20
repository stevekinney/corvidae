<script lang="ts" module>
  export const title = 'Basic guidance region';
  export const description = 'Provide contextual guidance claims to an application surface.';
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { Button, type GuidanceClaim, GuidanceRegion, useGuidance } from '@lostgradient/cinder';

  const claims = [
    { id: 'welcome', anchor: 'workspace-start', content: 'Start by exploring the workspace.' },
  ] satisfies GuidanceClaim[];
  let anchor: HTMLElement;
</script>

<GuidanceRegion
  {claims}
  version="1.0.0"
  anchorResolver={() => anchor?.querySelector('button') ?? null}
>
  {#snippet children()}
    {@const guidance = useGuidance()}
    <!-- The surface claims its guidance once it has mounted, so the guidance is on screen at rest;
         the button claims it again for a reader who has not dismissed it yet. -->
    <!-- The anchor wraps the button's whole box (inline-flex), so the panel sits its offset below the
         button. A plain inline span is only a line of text tall and would leave the panel touching
         the button. -->
    <span
      bind:this={anchor}
      style="display: inline-flex;"
      {@attach () => {
        tick().then(() => guidance.claim('welcome'));
      }}
    >
      <Button onclick={() => guidance.claim('welcome')}>Show welcome guidance</Button>
    </span>
  {/snippet}
</GuidanceRegion>
