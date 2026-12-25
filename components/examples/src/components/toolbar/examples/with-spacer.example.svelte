<script lang="ts" module>
  export const title = 'Toolbar with spacer';
  export const description =
    'Toolbar.Spacer pushes what finishes the work to the far edge, away from the tools that do it.';
</script>

<script lang="ts">
  import Bold from '@lucide/svelte/icons/bold';
  import Italic from '@lucide/svelte/icons/italic';
  import Link from '@lucide/svelte/icons/link';
  import { Button, Toolbar } from '@lostgradient/cinder';
</script>

<Toolbar aria-label="Editor actions">
  <Toolbar.Group>
    <Button iconOnly variant="ghost" aria-label="Bold" title="Bold">
      {#snippet leadingIcon()}<Bold size={16} aria-hidden="true" />{/snippet}
    </Button>
    <Button iconOnly variant="ghost" aria-label="Italic" title="Italic">
      {#snippet leadingIcon()}<Italic size={16} aria-hidden="true" />{/snippet}
    </Button>
    <Button iconOnly variant="ghost" aria-label="Link" title="Link">
      {#snippet leadingIcon()}<Link size={16} aria-hidden="true" />{/snippet}
    </Button>
  </Toolbar.Group>

  <Toolbar.Spacer />

  <Toolbar.Group>
    <Button variant="secondary">Preview</Button>
    <Button variant="primary">Publish</Button>
  </Toolbar.Group>
</Toolbar>
