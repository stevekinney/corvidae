<script lang="ts" module>
  export const title = 'Chromeless (full-bleed) modal';
  export const description =
    'chrome="none" suppresses the header, title, border, max-width, and body padding while keeping the focus trap, scroll lock, escape handling, and exit-transition lifecycle unchanged. aria-label supplies the accessible name since no visible title renders.';
</script>

<script lang="ts">
  import { Button, Modal } from '@lostgradient/cinder';

  let open = $state(false);
  let triggerRef: HTMLElement | null = $state(null);
</script>

<Button
  label="Open image viewer"
  onclick={(event) => {
    triggerRef = event.currentTarget;
    open = true;
  }}
/>

<Modal bind:open chrome="none" aria-label="Image viewer" closeButtonVisible={false} {triggerRef}>
  <!-- A chromeless modal paints no surface, so the content brings its own. This one is dark, so it
       is also a dark theme island: the text and the Button resolve their colours against it. -->
  <div
    data-cinder-modal-backdrop
    data-theme="dark"
    style="display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1rem; width: 100%; height: 100%; color: var(--cinder-text-default); background: rgba(0, 0, 0, 0.85);"
  >
    <p>Full-bleed content with no header or border.</p>
    <Button label="Close" onclick={() => (open = false)} />
  </div>
</Modal>
