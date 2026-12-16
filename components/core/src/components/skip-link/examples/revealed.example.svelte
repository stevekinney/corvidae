<script lang="ts" module>
  export const title = 'Revealed on focus';
  export const description =
    'The skip link as a keyboard user first sees it: pinned to the top-left corner of its container with a visible surface, border and focus ring. This example focuses the link on mount so the revealed state is always on show.';
</script>

<script lang="ts">
  import { SkipLink } from '@lostgradient/cinder';

  const uid = $props.id();

  // Focus the link without scrolling so its revealed state is on show.
  function focusLink(node: HTMLElement) {
    node.querySelector('a')?.focus({ preventScroll: true });
  }
</script>

<!-- A transform makes this box the containing block of the link's fixed position, so the link is
     pinned to the box's corner rather than the browser window's. -->
<div
  {@attach focusLink}
  style="position: relative; transform: translateZ(0); min-block-size: 6rem; border: 1px dashed var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <SkipLink target={`${uid}-main`}>Skip to main content</SkipLink>
  <main id={`${uid}-main`} style="padding: var(--cinder-space-4); padding-block-start: 3.5rem;">
    <p>Page content sits below the revealed link.</p>
  </main>
</div>
