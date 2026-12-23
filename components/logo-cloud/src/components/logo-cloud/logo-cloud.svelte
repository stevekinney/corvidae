<script lang="ts" module>
  export type {
    LogoCloudAlign,
    LogoCloudColumns,
    LogoCloudLayout,
    LogoCloudLogo,
    LogoCloudProps,
  } from './logo-cloud.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { LogoCloudLogo, LogoCloudProps } from './logo-cloud.types.ts';
  import './logo-cloud.css';

  let {
    logos,
    caption,
    children,
    layout = 'row',
    align = 'center',
    columns = 4,
    class: customClassName,
    ...rest
  }: LogoCloudProps = $props();

  const generatedId = $props.id();
  const captionId = `${generatedId}-caption`;

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 4.
  // A grid never has more columns than logos, so a short set still reaches the inline end.
  // A logo whose image fails to load shows the company's name instead of an empty tile. The
  // failure belongs to that source: a logo given a new `src` tries the new image.
  let failedLogoSources = $state<ReadonlyMap<string, string>>(new Map());

  const columnCount = $derived(
    Math.max(1, Math.min(columns >= 2 && columns <= 6 ? Math.trunc(columns) : 4, logos.length)),
  );
</script>

<div
  {...rest}
  class={classNames('cinder-logo-cloud', customClassName)}
  data-cinder-layout={layout}
  data-cinder-align={layout === 'row' ? align : undefined}
  data-cinder-columns={layout === 'grid' ? columnCount : undefined}
>
  <div class="cinder-logo-cloud__inner">
    {#if caption || children}
      <div class="cinder-logo-cloud__intro">
        {#if caption}
          <p id={captionId} class="cinder-logo-cloud__caption">{caption}</p>
        {/if}
        {#if children}
          <div class="cinder-logo-cloud__body">{@render children()}</div>
        {/if}
      </div>
    {/if}
    {#if logos.length > 0}
      <ul class="cinder-logo-cloud__list" aria-labelledby={caption ? captionId : undefined}>
        {#each logos as logo (logo.id)}
          <li class="cinder-logo-cloud__item">
            {#if logo.href}
              <a class="cinder-logo-cloud__link" href={logo.href}>
                {@render logoImage(logo)}
              </a>
            {:else}
              {@render logoImage(logo)}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>

{#snippet logoImage(logo: LogoCloudLogo)}
  {#if failedLogoSources.get(logo.id) === logo.src}
    <span class="cinder-logo-cloud__fallback">{logo.alt}</span>
  {:else}
    <img
      class="cinder-logo-cloud__image"
      src={logo.src}
      alt={logo.alt}
      width={logo.width}
      height={logo.height}
      loading="lazy"
      decoding="async"
      onerror={() => {
        failedLogoSources = new Map(failedLogoSources).set(logo.id, logo.src);
      }}
    />
  {/if}
{/snippet}
