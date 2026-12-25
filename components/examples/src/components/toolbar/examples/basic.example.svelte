<script lang="ts" module>
  export const title = 'Text formatting toolbar';
  export const description =
    'The controls for one thing, kept together as a single Tab stop: arrow keys move between them, and Tab goes straight past to the text.';
</script>

<script lang="ts">
  import AlignCenter from '@lucide/svelte/icons/align-center';
  import AlignLeft from '@lucide/svelte/icons/align-left';
  import AlignRight from '@lucide/svelte/icons/align-right';
  import Bold from '@lucide/svelte/icons/bold';
  import Italic from '@lucide/svelte/icons/italic';
  import Underline from '@lucide/svelte/icons/underline';
  import { Button, Toolbar } from '@lostgradient/cinder';

  let bold = $state(true);
  let italic = $state(false);
  let underline = $state(false);
  let alignment = $state<'start' | 'center' | 'end'>('start');
</script>

<div style="display: grid; gap: var(--cinder-space-4); inline-size: 100%; max-inline-size: 32rem;">
  <Toolbar aria-label="Text formatting">
    <Toolbar.Group aria-label="Style">
      <Button
        iconOnly
        variant="ghost"
        aria-label="Bold"
        title="Bold"
        aria-pressed={bold}
        onclick={() => (bold = !bold)}
      >
        {#snippet leadingIcon()}<Bold size={16} aria-hidden="true" />{/snippet}
      </Button>
      <Button
        iconOnly
        variant="ghost"
        aria-label="Italic"
        title="Italic"
        aria-pressed={italic}
        onclick={() => (italic = !italic)}
      >
        {#snippet leadingIcon()}<Italic size={16} aria-hidden="true" />{/snippet}
      </Button>
      <Button
        iconOnly
        variant="ghost"
        aria-label="Underline"
        title="Underline"
        aria-pressed={underline}
        onclick={() => (underline = !underline)}
      >
        {#snippet leadingIcon()}<Underline size={16} aria-hidden="true" />{/snippet}
      </Button>
    </Toolbar.Group>

    <Toolbar.Group aria-label="Alignment">
      <Button
        iconOnly
        variant="ghost"
        aria-label="Align left"
        title="Align left"
        aria-pressed={alignment === 'start'}
        onclick={() => (alignment = 'start')}
      >
        {#snippet leadingIcon()}<AlignLeft size={16} aria-hidden="true" />{/snippet}
      </Button>
      <Button
        iconOnly
        variant="ghost"
        aria-label="Align center"
        title="Align center"
        aria-pressed={alignment === 'center'}
        onclick={() => (alignment = 'center')}
      >
        {#snippet leadingIcon()}<AlignCenter size={16} aria-hidden="true" />{/snippet}
      </Button>
      <Button
        iconOnly
        variant="ghost"
        aria-label="Align right"
        title="Align right"
        aria-pressed={alignment === 'end'}
        onclick={() => (alignment = 'end')}
      >
        {#snippet leadingIcon()}<AlignRight size={16} aria-hidden="true" />{/snippet}
      </Button>
    </Toolbar.Group>
  </Toolbar>

  <div
    style:font-weight={bold ? 'var(--cinder-font-bold)' : undefined}
    style:font-style={italic ? 'italic' : undefined}
    style:text-decoration={underline ? 'underline' : undefined}
    style:text-align={alignment}
  >
    The ferry leaves at eight, so meet by the ticket window a little before.
  </div>
</div>
