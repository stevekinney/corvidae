<script lang="ts" module>
  export type {
    FeaturedIconAppearance,
    FeaturedIconProps,
    FeaturedIconShape,
    FeaturedIconSize,
    FeaturedIconTone,
  } from './featured-icon.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';

  import type { FeaturedIconProps } from './featured-icon.types.ts';
  import './featured-icon.css';

  let {
    icon,
    tone = 'accent',
    appearance = 'soft',
    shape = 'square',
    size = 'md',
    label,
    class: customClassName,
    children,
    ...rest
  }: FeaturedIconProps = $props();

  // A value outside the allow-list falls back to the default, never to an attribute no rule matches.
  const safeTone = $derived(
    tone === 'neutral' || tone === 'success' || tone === 'warning' || tone === 'danger'
      ? tone
      : 'accent',
  );
  const safeAppearance = $derived(
    appearance === 'solid' || appearance === 'outline' ? appearance : 'soft',
  );
  const safeShape = $derived(shape === 'circle' ? 'circle' : 'square');
  const safeSize = $derived(size === 'sm' || size === 'lg' || size === 'xl' ? size : 'md');
  const accessibleName = $derived(typeof label === 'string' && label !== '' ? label : undefined);
</script>

<span
  {...rest}
  class={classNames('cinder-featured-icon', customClassName)}
  data-cinder-tone={safeTone}
  data-cinder-appearance={safeAppearance}
  data-cinder-shape={safeShape}
  data-cinder-size={safeSize}
  role={accessibleName === undefined ? undefined : 'img'}
  aria-label={accessibleName}
  aria-hidden={accessibleName === undefined ? 'true' : undefined}
>
  {#if icon}
    {const Icon = $derived(icon)}
    <Icon aria-hidden="true" />
  {:else}
    {@render children?.()}
  {/if}
</span>
