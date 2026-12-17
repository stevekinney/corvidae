<script lang="ts" module>
  export const title = 'Skip link';
  export const description =
    'Focusable skip link revealed on keyboard focus. Tab into this example to see it appear.';
</script>

<script lang="ts">
  import { Link, VisuallyHidden } from '@lostgradient/cinder';
</script>

<!-- `contain: layout` makes the box the containing block of the revealed (fixed) skip link, so it
     appears inside the example, not over the page. The box keeps an even padding at rest; the band
     the link needs opens above the navigation only while the link has focus, so the resting card
     does not read as missing content. -->
<div class="skip-link-demo">
  <VisuallyHidden as="a" href="#example-main" focusable>Skip to main content</VisuallyHidden>

  <nav aria-label="Example navigation" style="display: flex; gap: var(--cinder-space-4);">
    <Link href="#example-main">Home</Link>
    <Link href="#example-main">About</Link>
    <Link href="#example-main">Contact</Link>
  </nav>

  <!-- tabindex="-1" lets the browser move focus to this landmark on activation -->
  <main id="example-main" tabindex="-1" style="margin-top: 1rem;">
    <p>Main content area.</p>
  </main>
</div>

<style>
  .skip-link-demo {
    position: relative;
    contain: layout;
    min-block-size: 5rem;
    padding: 1rem;
    border: var(--cinder-border-width) dashed var(--cinder-border-strong);
    border-radius: var(--cinder-radius-md);
  }

  /* The band clears the revealed link and its ring above the navigation. */
  .skip-link-demo:has(:global(.cinder-sr-only-focusable:focus-visible)) {
    padding-block-start: 4rem;
  }

  /* The revealed link reads as a link, in the same colour as the links it skips past. */
  .skip-link-demo :global(.cinder-sr-only-focusable:focus-visible) {
    color: var(--cinder-accent-text);
  }
</style>
