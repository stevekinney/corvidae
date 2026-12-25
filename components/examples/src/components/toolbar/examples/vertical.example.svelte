<script lang="ts" module>
  export const title = 'Vertical toolbar';
  export const description =
    'Vertical orientation swaps the arrow keys to Up and Down. A tool palette is a set of toggles: the active tool is pressed.';
</script>

<script lang="ts">
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import MousePointer2 from '@lucide/svelte/icons/mouse-pointer-2';
  import Pen from '@lucide/svelte/icons/pen';
  import { Button, Toolbar } from '@lostgradient/cinder';

  const tools = [
    { id: 'select', label: 'Select', icon: MousePointer2 },
    { id: 'pen', label: 'Pen', icon: Pen },
    { id: 'comment', label: 'Comment', icon: MessageSquare },
  ];
  let active = $state('select');
</script>

<Toolbar aria-label="Canvas tools" orientation="vertical">
  <Toolbar.Group>
    {#each tools as tool (tool.id)}
      <Button
        iconOnly
        variant="ghost"
        aria-label={tool.label}
        title={tool.label}
        aria-pressed={active === tool.id}
        onclick={() => (active = tool.id)}
      >
        {#snippet leadingIcon()}<tool.icon size={16} aria-hidden="true" />{/snippet}
      </Button>
    {/each}
  </Toolbar.Group>
</Toolbar>
