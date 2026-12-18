<script lang="ts">
  // A stand-in icon with Footer's icon contract: it takes `size` and `aria-hidden`.
  let { size = 24, 'aria-hidden': ariaHidden }: { size?: number; 'aria-hidden'?: 'true' } =
    $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden={ariaHidden}>
  <circle cx="12" cy="12" r="4" />
</svg>
