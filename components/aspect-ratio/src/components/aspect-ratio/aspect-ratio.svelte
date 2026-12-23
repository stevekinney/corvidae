<script lang="ts" module>
  export type {
    AspectRatioElement,
    AspectRatioOverflow,
    AspectRatioProps,
  } from './aspect-ratio.types.ts';
</script>

<script lang="ts">
  import type { AspectRatioProps } from './aspect-ratio.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './aspect-ratio.css';

  let {
    ratio = '16/9',
    overflow = 'hidden',
    maxInlineSize,
    as = 'div',
    class: className,
    children,
    ...rest
  }: AspectRatioProps = $props();

  const ratioValue = $derived(
    typeof ratio === 'string'
      ? ratio
      : Number.isFinite(ratio) && ratio > 0
        ? String(ratio)
        : undefined,
  );
</script>

<svelte:element
  this={as}
  {...rest}
  class={classNames('cinder-aspect-ratio', className)}
  data-cinder-overflow={overflow}
  style:aspect-ratio={ratioValue}
  style:max-inline-size={maxInlineSize}
>
  {@render children()}
</svelte:element>
