<script lang="ts" module>
  /**
   * Test fixture that wraps Image with a fallback snippet. Used to verify the
   * error → fallback rendering path.
   */
  import type { ImageSource } from '../../components/image/image.types.ts';

  export type ImageFallbackFixtureProps = {
    src: string;
    alt: string;
    ratio?: string;
    sources?: ImageSource[];
  };
</script>

<script lang="ts">
  import Image from '../../components/image/image.svelte';

  let { src, alt, ratio, sources }: ImageFallbackFixtureProps = $props();

  const ratioProps = $derived(ratio !== undefined ? { ratio } : {});
  const sourceProps = $derived(sources !== undefined ? { sources } : {});
</script>

<Image {src} {alt} {...ratioProps} {...sourceProps}>
  {#snippet fallback()}
    <span data-testid="image-fallback">Could not load image</span>
  {/snippet}
</Image>
