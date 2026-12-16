<script lang="ts" module>
  export const title = 'Skip link';
  export const description =
    'Focusable skip link revealed on keyboard focus. Tab into this example to see it appear.';
</script>

<script lang="ts">
  import { Link, VisuallyHidden } from '@lostgradient/cinder';
</script>

<!-- `contain: layout` makes the box the containing block of the revealed (fixed) skip link, so it
     appears inside the example, in the band the top padding keeps clear, not over the page. -->
<div
  style="position: relative; contain: layout; min-height: 80px; border: var(--cinder-border-width) dashed var(--cinder-border-strong); border-radius: var(--cinder-radius-md); padding: 3rem 1rem 1rem;"
>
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
