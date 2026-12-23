<script lang="ts" module>
  export type { ImageProps } from './image.types.ts';
</script>

<script lang="ts">
  import type { ImageProps } from './image.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { createAttachmentKey } from 'svelte/attachments';
  import './image.css';

  let {
    src,
    alt,
    sources,
    width,
    height,
    ratio,
    fit,
    size,
    loading = 'lazy',
    decoding = 'async',
    placeholder,
    class: className,
    fallback,
    onload,
    onerror,
    ...rest
  }: ImageProps = $props();

  // Track which request has loaded or errored so derived flags reset
  // synchronously when src or sources change without scheduling a reset effect.
  const request = $derived(sources?.length ? JSON.stringify([src, sources]) : src);
  let loadedRequest = $state<string | null>(null);
  let erroredRequest = $state<string | null>(null);
  let loadingRequest = $state<string | null>(null);
  const loaded = $derived(loadedRequest === request);
  const errored = $derived(erroredRequest === request);
  // The image is visible unless the script found it incomplete, so server HTML that is never
  // hydrated shows it, and an image that arrived before the script never turns transparent.
  const loadingState = $derived(loadingRequest === request && !loaded && !errored);
  // A failed source always swaps the broken `<img>` for a fallback: the consumer's snippet, or a
  // built-in surface carrying the alt text, so the box never collapses to the browser's glyph.
  const showFallback = $derived(errored);

  function handleLoad(event: Event) {
    loadedRequest = request;
    onload?.(event);
  }

  function handleError(event: Event) {
    erroredRequest = request;
    onerror?.(event);
  }

  // Cached/SSR-hydrated images may already be complete before the load
  // handler is attached. Detect that case via an attachment that fires
  // when the element mounts, and treat it as loaded. Only an image still on
  // its way takes the loading state, and fades in when it arrives.
  function detectLoadState(node: HTMLImageElement) {
    // Read before the branch, so a new source runs this again.
    const current = request;
    if (!node.complete) loadingRequest = current;
    else if (node.naturalWidth > 0) loadedRequest = current;
  }

  // One set of `<img>` attributes for the two places it is drawn. A `{@render}` or a nested block
  // would add hydration markers to the server HTML of an image without sources.
  const loadStateKey = createAttachmentKey();
  const imageAttributes = $derived({
    class: 'cinder-image__img',
    src,
    alt,
    width,
    height,
    loading,
    decoding,
    onload: handleLoad,
    onerror: handleError,
    [loadStateKey]: detectLoadState,
    ...rest,
  });

  // Stop emitting the inline background-image once the real image has loaded
  // (or errored) so the placeholder doesn't leak behind a transparent image
  // or a fallback snippet.
  const cssUrl = $derived(
    placeholder && !loaded && !errored ? buildCssUrl(placeholder) : undefined,
  );

  // Decorative images (alt="") should stay invisible to assistive tech even
  // when the fallback renders — otherwise we'd announce an unnamed image-like
  // region. Meaningful images keep their accessible name via role + label.
  const fallbackRole = $derived(showFallback && alt !== '' ? 'img' : undefined);
  const fallbackLabel = $derived(showFallback && alt !== '' ? alt : undefined);
  const fallbackHidden = $derived(showFallback && alt === '' ? true : undefined);

  // The wrapper's box comes from `ratio`; without one, from the native `width` and `height` when
  // both are given (the image's own proportions, so nothing is cropped), so a source that fails to
  // load keeps the box the image would have had instead of collapsing to the broken-image glyph.
  // A named `size` owns its own proportions.
  const wrapperRatio = $derived(
    ratio ??
      (size === undefined && width !== undefined && height !== undefined && width > 0 && height > 0
        ? `${width} / ${height}`
        : undefined),
  );

  // The native `width` is the image's own size, so the box never grows past it: dropped into a wide
  // column, a 600px image stays 600px instead of filling the column to a hero. It still shrinks to
  // a narrower container (the wrapper's `max-width: 100%`). A named `size` owns its own width.
  const wrapperMaximumWidth = $derived(
    size === undefined && width !== undefined && width > 0 ? `${width}px` : undefined,
  );

  function buildCssUrl(value: string): string {
    // Quote and escape the URL so values containing parens, spaces, or quotes
    // remain valid CSS — works for both plain URLs and data: URIs.
    const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
    return `url("${escaped}")`;
  }
</script>

<div
  class={classNames('cinder-image', className)}
  data-cinder-loading={loadingState ? '' : undefined}
  data-cinder-loaded={loaded ? '' : undefined}
  data-cinder-errored={errored ? '' : undefined}
  data-cinder-fallback={showFallback ? '' : undefined}
  data-cinder-fit={fit}
  data-cinder-size={size}
  role={fallbackRole}
  aria-label={fallbackLabel}
  aria-hidden={fallbackHidden}
  style:aspect-ratio={wrapperRatio}
  style:max-inline-size={wrapperMaximumWidth}
  style:background-image={cssUrl}
>
  {#if showFallback}
    {#if fallback}
      {@render fallback()}
    {:else if alt !== ''}
      <span class="cinder-image__fallback" aria-hidden="true">{alt}</span>
    {/if}
  {:else if sources?.length}
    <picture class="cinder-image__picture">
      {#each sources as source, index (index)}
        <source
          srcset={source.srcset}
          type={source.type}
          sizes={source.sizes}
          media={source.media}
        />
      {/each}
      <img {...imageAttributes} />
    </picture>
  {:else}
    <img {...imageAttributes} />
  {/if}
</div>
