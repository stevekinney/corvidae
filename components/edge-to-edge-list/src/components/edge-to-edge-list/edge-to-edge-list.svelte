<script lang="ts" module>
  export type { EdgeToEdgeListProps } from './edge-to-edge-list.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { EdgeToEdgeListProps } from './edge-to-edge-list.types.ts';
  import './edge-to-edge-list.css';

  let {
    gutter = 'var(--cinder-pad-page)',
    class: customClassName,
    children,
    ...rest
  }: EdgeToEdgeListProps = $props();
</script>

<div
  {...rest}
  class={classNames('cinder-edge-to-edge-list', customClassName)}
  style:--_cinder-edge-to-edge-list-gutter={gutter}
>
  {@render children()}
</div>
