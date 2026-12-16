<script lang="ts" module>
  export const title = 'Square ratio';
  export const description =
    'String ratios pass through unchanged, including human-readable forms like 1 / 1.';
</script>

<script lang="ts">
  import { AspectRatio } from '@lostgradient/cinder';
</script>

<AspectRatio ratio="1 / 1" maxInlineSize="16rem">
  <div
    style="display: grid; place-items: center; inline-size: 100%; block-size: 100%; border: var(--cinder-border-width) dashed var(--cinder-border); border-radius: 999px; background: radial-gradient(circle at 30% 30%, color-mix(in oklch, var(--cinder-accent-solid), var(--cinder-surface-canvas) 78%), color-mix(in oklch, var(--cinder-accent-solid), var(--cinder-surface-canvas) 60%)); color: var(--cinder-text-default); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
  >
    1 / 1
  </div>
</AspectRatio>
