<script lang="ts" module>
  export const title = 'Basic focus trap';
  export const description =
    'Keeps Tab navigation inside the rendered surface until the trap is removed.';
</script>

<script lang="ts">
  import { Button, FocusTrap } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<p style="margin-block: 0 var(--cinder-space-3); color: var(--cinder-text-muted);">
  Open the trap, then press Tab: focus cycles between Cancel and Save changes until either one
  closes it and returns focus to the opener.
</p>

<Button id="focus-trap-opener" onclick={() => (open = !open)}>
  {open ? 'Close focus trap' : 'Open focus trap'}
</Button>

{#if open}
  <!--
    The trap returns focus to whatever held it when it opened. Safari does not focus a button when
    it is clicked, so nothing would hold it: restoreFallback names the opener so focus always
    comes back to it, in every browser and when the trap is closed from outside.
  -->
  <FocusTrap
    restoreFallback="#focus-trap-opener"
    style="
      display: inline-flex;
      gap: var(--cinder-space-3);
      margin-block-start: var(--cinder-space-4);
      padding: var(--cinder-space-4);
      border: var(--cinder-border-width) solid var(--cinder-border);
      border-radius: var(--cinder-radius-lg);
      background: var(--cinder-surface-raised);
    "
  >
    <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
    <Button variant="primary" onclick={() => (open = false)}>Save changes</Button>
  </FocusTrap>
{/if}
