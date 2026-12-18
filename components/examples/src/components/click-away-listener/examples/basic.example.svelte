<script lang="ts" module>
  export const title = 'Basic click-away listener';
  export const description =
    'Calls a function when the user presses a pointer outside the wrapped subtree.';
</script>

<script lang="ts">
  import { Button, ClickAwayListener } from '@lostgradient/cinder';

  let open = $state(false);

  // A per-mount prefix, so the page can show this example twice without repeating an id.
  const uid = $props.id();

  // ClickAwayListener does not manage focus. Closing from the keyboard or the Close button removes
  // the region that held focus, so return it to the opener. A click away leaves focus where the
  // person pressed.
  function closeAndRestoreFocus() {
    open = false;
    document.getElementById(`${uid}-inline-editor-opener`)?.focus();
  }
</script>

<Button id="{uid}-inline-editor-opener" onclick={() => (open = true)}>Open inline editor</Button>

{#if open}
  <ClickAwayListener
    onClickAway={() => (open = false)}
    style="
      display: inline-flex;
      flex-direction: column;
      gap: var(--cinder-space-3);
      margin-block-start: var(--cinder-space-4);
      padding: var(--cinder-space-4);
      border: var(--cinder-border-width) solid var(--cinder-border);
      border-radius: var(--cinder-radius-lg);
      background: var(--cinder-surface-raised);
    "
  >
    <p style="margin: 0;">Click outside this box to dismiss it.</p>
    <Button variant="secondary" onclick={closeAndRestoreFocus}>Close</Button>
  </ClickAwayListener>
{/if}
