<script lang="ts" module>
  export type { StackAlign, StackDirection, StackJustify, StackProps } from './stack.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { StackProps } from './stack.types.ts';
  import './stack.css';

  let {
    direction = 'column',
    gap,
    rhythm,
    align = 'stretch',
    justify = 'start',
    wrap = false,
    as = 'div',
    class: customClassName,
    children,
    ...rest
  }: StackProps = $props();
</script>

<svelte:element
  this={as}
  {...rest}
  class={classNames('cinder-stack', customClassName)}
  data-cinder-direction={direction}
  data-cinder-rhythm={rhythm}
  data-cinder-align={align}
  data-cinder-justify={justify}
  data-cinder-wrap={wrap ? '' : undefined}
  style:--_cinder-stack-gap={gap}
>
  {@render children?.()}
</svelte:element>
