<script lang="ts" module>
  export const title = 'Basic context menu';
  export const description =
    'A right-click menu positioned at the pointer using dropdown menu parts. The trigger wraps a visible, focusable region, so a person can see where to right-click, and the Menu key or Shift+F10 opens it from the keyboard.';
</script>

<script lang="ts">
  import { ContextMenu } from '@lostgradient/cinder';
</script>

<ContextMenu>
  <ContextMenu.Trigger>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -- the region must take focus so the Menu key can open the menu. -->
    <div
      role="group"
      tabindex="0"
      aria-label="Quarterly report, right-click for actions"
      style="display: flex; flex-direction: column; justify-content: center; gap: var(--cinder-space-1); min-block-size: 6rem; padding: var(--cinder-space-4); border: var(--cinder-border-width) dashed var(--cinder-border-strong); border-radius: var(--cinder-radius-lg); background: var(--cinder-surface); cursor: context-menu;"
    >
      <strong>Quarterly report.pdf</strong>
      <span style="color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
        Right-click anywhere in this panel, or focus it and press the Menu key.
      </span>
    </div>
  </ContextMenu.Trigger>

  <ContextMenu.Menu>
    <ContextMenu.Item onclick={() => {}}>Cut</ContextMenu.Item>
    <ContextMenu.Item onclick={() => {}}>Copy</ContextMenu.Item>
    <ContextMenu.Separator />
    <ContextMenu.Item variant="danger" onclick={() => {}}>Delete</ContextMenu.Item>
  </ContextMenu.Menu>
</ContextMenu>
