<script lang="ts" module>
  export type {
    HeroHeadingLevel,
    HeroLayout,
    HeroMediaFrame,
    HeroMediaPlacement,
    HeroProps,
    HeroTone,
  } from './hero.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { HeroProps } from './hero.types.ts';
  import './hero.css';

  let {
    title,
    headingLevel = 1,
    description,
    announcement,
    actions,
    media,
    children,
    layout = 'centered',
    mediaPlacement = 'end',
    tone = 'plain',
    mediaFrame = 'none',
    class: customClassName,
    ...rest
  }: HeroProps = $props();

  const generatedId = $props.id();
  const headingId = `${generatedId}-title`;

  // Only 1 and 2 are typed; an untyped caller's other value falls back to 1, never <h0> or <h9>.
  const level = $derived(headingLevel === 2 ? 2 : 1);
</script>

<section
  {...rest}
  class={classNames('cinder-hero', customClassName)}
  aria-labelledby={headingId}
  data-cinder-layout={layout}
  data-cinder-tone={tone}
  data-cinder-media-placement={layout === 'split' ? mediaPlacement : undefined}
>
  {#if layout === 'backdrop' && media}
    <div class="cinder-hero__backdrop">{@render media()}</div>
  {/if}
  {#if tone === 'glow'}
    <div class="cinder-hero__glow" aria-hidden="true"></div>
  {/if}
  <div class="cinder-hero__inner">
    <div class="cinder-hero__copy">
      {#if announcement}
        <div class="cinder-hero__announcement">{@render announcement()}</div>
      {/if}
      <svelte:element this={`h${level}`} id={headingId} class="cinder-hero__title"
        >{title}</svelte:element
      >
      {#if description}
        <p class="cinder-hero__description">{description}</p>
      {/if}
      {#if actions}
        <div class="cinder-hero__actions">{@render actions()}</div>
      {/if}
      {#if children}
        <div class="cinder-hero__extra">{@render children()}</div>
      {/if}
    </div>
    {#if media && layout !== 'backdrop'}
      <div class="cinder-hero__media" data-cinder-frame={mediaFrame}>{@render media()}</div>
    {/if}
  </div>
</section>
