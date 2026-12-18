<script lang="ts" module>
  export const title = 'Embedded media composition';
  export const description =
    'A 4 / 3 box. Children fill it by absolutely positioning themselves with inset: 0 inside the relative wrapper, which is how a video or an image covers the whole ratio.';
</script>

<script lang="ts">
  import { AspectRatio } from '@lostgradient/cinder';
</script>

<AspectRatio ratio="4 / 3" maxInlineSize="32rem">
  <div
    style="position: absolute; inset: 0; display: grid; place-items: center; inline-size: 100%; block-size: 100%; border: var(--cinder-border-width) dashed var(--cinder-border); border-radius: var(--cinder-radius-md); background: repeating-linear-gradient(-45deg, color-mix(in oklch, var(--cinder-border), transparent 80%), color-mix(in oklch, var(--cinder-border), transparent 80%) 0.75rem, color-mix(in oklch, var(--cinder-border), transparent 55%) 0.75rem, color-mix(in oklch, var(--cinder-border), transparent 55%) 1.5rem); color: var(--cinder-text-muted); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
  >
    4 / 3 media fills the box
  </div>
</AspectRatio>
