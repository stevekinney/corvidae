<script lang="ts" module>
  export const title = 'Basic usage';
  export const description =
    'Tab into this example to reveal the skip link, then press Enter to jump focus to the main content area.';
</script>

<script lang="ts">
  import { Button, SkipLink } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let mainId = $derived(`${mountIdPrefix ?? uid}-main`);
</script>

<div
  style="position: relative; min-height: 80px; border: 1px dashed var(--cinder-border); border-radius: var(--cinder-radius-md); padding: var(--cinder-space-4);"
>
  <SkipLink target={mainId} />

  <nav aria-label="Example navigation" style="display: flex; gap: var(--cinder-space-2);">
    <Button href={`#${mainId}`} variant="ghost" size="sm">Home</Button>
    <Button href={`#${mainId}`} variant="ghost" size="sm">About</Button>
    <Button href={`#${mainId}`} variant="ghost" size="sm">Contact</Button>
  </nav>

  <main id={mainId} style="margin-top: var(--cinder-space-4);">
    <p>Main content area. Focus lands here when the skip link is activated.</p>
  </main>
</div>
