<script lang="ts" module>
  export const title = 'Transformed ancestor anchoring';
  export const description =
    'Hover the trigger after scrolling the transformed preview shell to verify tooltip fixed-position anchoring.';
</script>

<script lang="ts">
  import { Button, Tooltip } from '@lostgradient/cinder';
</script>

<div
  data-testid="transformed-ancestor-example"
  style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; max-inline-size: 40rem;"
>
  <p style="margin: 0;">
    The tooltip trigger sits inside a transformed card and an inner scroll container. Hover after
    scrolling the viewport to confirm the tooltip still anchors to the button instead of the
    wrapper.
  </p>

  <div
    data-testid="transformed-shell"
    style="transform: scale(0.98); transform-origin: top left; min-inline-size: 0; padding: 1rem; border-radius: 1rem; background: var(--cinder-surface-raised); border: var(--cinder-border-width) solid var(--cinder-border);"
  >
    <div
      data-testid="transformed-scroll-container"
      style="overflow: auto; inline-size: 28rem; max-inline-size: 100%; block-size: 18rem; padding: 1.5rem; border-radius: 0.75rem; background: var(--cinder-surface-inset); border: var(--cinder-border-width) solid var(--cinder-border);"
    >
      <!-- The trigger starts inside the visible part of the box; the content is still larger than the
           box, so it scrolls and the tooltip must keep following the trigger. -->
      <div style="width: 48rem; height: 30rem; padding-top: 4rem; padding-left: 1rem;">
        <Tooltip text="Transformed ancestor tooltip anchor" placement="bottom" closeOnPress={false}>
          <span data-testid="transformed-tooltip-trigger">
            <Button variant="secondary">Hover for anchored tooltip</Button>
          </span>
        </Tooltip>
      </div>
    </div>
  </div>
</div>
