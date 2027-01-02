<script lang="ts" module>
  export const title = 'Reservations';
  export const description =
    'A scrolling reservation detail with navigation and a contextual save action.';
</script>

<script lang="ts">
  import { AppBar } from '@lostgradient/cinder';
  import Star from '@lucide/svelte/icons/star';
  let showingReservation = $state(true);
  let saved = $state(false);
</script>

{#snippet saveIcon()}<Star class="cinder-icon-md" aria-hidden="true" />{/snippet}

<div
  style="max-inline-size: 375px; block-size: 20rem; overflow: auto; margin-inline: auto; border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-lg);"
>
  {#if showingReservation}
    <AppBar
      title="Reservation"
      headingLevel={2}
      back={{ onclick: () => (showingReservation = false) }}
      actions={[
        {
          label: saved ? 'Remove saved reservation' : 'Save reservation',
          icon: saveIcon,
          onclick: () => (saved = !saved),
        },
      ]}
    />
    <section style="padding: 1rem; min-block-size: 30rem;">
      <h3>Table for two</h3>
      <p>Friday at 7:00 p.m.</p>
      <p>{saved ? 'Saved reservation' : 'Reservation details'}</p>
      <p>Scroll to see the bar stay in place.</p>
    </section>
  {:else}
    <AppBar title="Reservations" headingLevel={2} />
    <div style="padding: 1rem;">
      <button type="button" onclick={() => (showingReservation = true)}
        >Table for two, Friday at 7:00 p.m.</button
      >
    </div>
  {/if}
</div>
