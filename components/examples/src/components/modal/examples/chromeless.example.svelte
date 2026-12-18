<script lang="ts" module>
  export const title = 'Chromeless (full-bleed) modal';
  export const description =
    'chrome="none" suppresses the header, title, border, max-width, and body padding while keeping the focus trap, scroll lock, escape handling, and exit-transition lifecycle unchanged. aria-label supplies the accessible name since no visible title renders. The content brings its own surface; the close control is still drawn, as a raised chip in the corner that reads over any content, so a chromeless dialog always has a visible way out.';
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

<Modal bind:open chrome="none" aria-label="Image viewer" {triggerRef}>
  <!-- A chromeless modal paints no surface, so the content brings its own. The wrapper is the
       scrim (a press on it dismisses) and the card is a themed raised surface, so its text and
       its Close button keep their contrast in light and dark. -->
  <div
    data-cinder-modal-backdrop
    style="display: flex; align-items: center; justify-content: center; padding: var(--cinder-space-4); width: 100%; height: 100%;"
  >
    <div
      style="display: flex; flex-direction: column; align-items: flex-start; gap: var(--cinder-space-4); padding: var(--cinder-space-6); border-radius: var(--cinder-radius-lg); background: var(--cinder-surface-raised); color: var(--cinder-text-default); box-shadow: var(--cinder-shadow-lg);"
    >
      <p style="margin: 0;">Full-bleed content with no header or border.</p>
    </div>
  </div>
</Modal>
