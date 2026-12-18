<script lang="ts" module>
  export const title = 'Basic focus trap';
  export const description =
    'Keeps Tab navigation inside the rendered surface until the trap is removed.';
</script>

<script lang="ts">
  import { Button, FocusTrap } from '@lostgradient/cinder';

  let open = $state(false);

  // A per-mount prefix, so the page can show this example twice without repeating an id.
  const uid = $props.id();
</script>

<p style="margin-block: 0 var(--cinder-space-3); color: var(--cinder-text-muted);">
  Open the trap, then press Tab: focus cycles between Cancel and Save changes until either one
  closes it and returns focus to the opener.
</p>

<!-- A column, so the trap's region sits below the opener at every width instead of beside it. -->
<div style="display: grid; justify-items: start; gap: var(--cinder-space-4);">
  <Button id="{uid}-focus-trap-opener" onclick={() => (open = !open)}>
    {open ? 'Close focus trap' : 'Open focus trap'}
  </Button>

  {#if open}
    <!--
    The trap returns focus to whatever held it when it opened. Safari does not focus a button when
    it is clicked, so nothing would hold it: restoreFallback names the opener so focus always
    comes back to it, in every browser and when the trap is closed from outside.
  -->
    <FocusTrap
      restoreFallback="#{uid}-focus-trap-opener"
      data-focus-trap-state="active"
      style="
      display: grid;
      gap: var(--cinder-space-3);
      padding: var(--cinder-space-4);
      border: var(--cinder-border-width) solid var(--cinder-ring-color);
      border-radius: var(--cinder-radius-lg);
      background: var(--cinder-surface-raised);
    "
    >
      <!-- The accent border and this line tell an active trap from a plain box. -->
      <span style="color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
        Focus is trapped here.
      </span>
      <div style="display: flex; flex-wrap: wrap; gap: var(--cinder-space-3);">
        <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
        <Button variant="primary" onclick={() => (open = false)}>Save changes</Button>
      </div>
    </FocusTrap>
  {/if}
</div>
