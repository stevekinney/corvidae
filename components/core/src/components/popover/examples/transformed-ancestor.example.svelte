<script lang="ts" module>
  export const title = 'Transformed ancestor anchoring';
  export const description =
    'Scroll a transformed preview shell, then open the popover to verify fixed-position Floating UI anchoring.';
</script>

<script lang="ts">
  import { Button, Popover } from '@lostgradient/cinder';

  let open = $state(false);
  let triggerElement: HTMLElement | null = $state(null);

  function togglePopover() {
    open = !open;
  }
</script>

<div
  data-testid="transformed-ancestor-example"
  style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; max-width: 40rem; padding-inline-end: 2rem;"
>
  <p style="margin: 0;">
    This fixture nests the trigger inside a transformed card and a scrollable inner viewport. The
    popover should still align after the scroll container moves away from zero.
  </p>

  <div
    data-testid="transformed-shell"
    style="min-width: 0; transform: translate3d(32px, 0, 0) scale(0.98); transform-origin: top left; padding: 1rem; border-radius: 1rem; background: var(--cinder-surface-raised); border: var(--cinder-border-width) solid var(--cinder-border);"
  >
    <div
      data-testid="transformed-scroll-container"
      style="overflow: auto; width: min(28rem, 100%); height: 18rem; padding: 1.5rem; border-radius: 0.75rem; background: var(--cinder-surface); border: var(--cinder-border-width) solid var(--cinder-border-muted);"
    >
      <div style="width: 48rem; height: 30rem; padding-top: 10rem; padding-left: 12rem;">
        <Button
          variant="secondary"
          data-testid="transformed-popover-trigger"
          onclick={(event) => {
            triggerElement = event.currentTarget;
            togglePopover();
          }}
        >
          Toggle anchored popover
        </Button>

        <Popover
          bind:open
          triggerRef={triggerElement}
          placement="bottom"
          label="Transformed ancestor popover"
          class="transformed-ancestor-popover-panel"
        >
          <div style="display: grid; gap: 0.5rem; min-width: 14rem;">
            <strong>Anchored popover</strong>
            <p style="margin: 0; color: var(--cinder-text-muted);">
              This panel should remain attached to the trigger after scrolling the transformed
              container.
            </p>
          </div>
        </Popover>
      </div>
    </div>
  </div>
</div>
