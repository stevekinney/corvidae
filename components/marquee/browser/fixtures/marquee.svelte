<script lang="ts">
  import { default as Marquee } from '@lostgradient/marquee/components/marquee/index.ts';

  let label = $state('Announcements');
</script>

<div id="example-mount-label">
  <label>
    Marquee label
    <input aria-label="label" bind:value={label} />
  </label>

  {#if label}
    <Marquee {label}>
      <span>Scheduled maintenance</span>
      <span>New team members</span>
      <span>Product updates</span>
    </Marquee>
  {:else}
    <Marquee>
      <span>Scheduled maintenance</span>
      <span>New team members</span>
      <span>Product updates</span>
    </Marquee>
  {/if}
</div>

<button id="before-scrolling-marquee" type="button">Before scrolling announcements</button>
<div id="example-mount-overflow" class="overflow-layout">
  <Marquee label="Scrollable announcements">
    <span>Scheduled maintenance for all regions.</span>
    <span>New team members joining this month.</span>
    <span>Product updates and release announcements.</span>
  </Marquee>
</div>

<style>
  .overflow-layout {
    inline-size: 20rem;
  }
</style>
