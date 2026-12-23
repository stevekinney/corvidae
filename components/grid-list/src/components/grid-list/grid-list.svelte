<script lang="ts" module>
  export type { GridListProps } from './grid-list.types.ts';
</script>

<script lang="ts">
  import { default as Grid, type GridProps } from '@lostgradient/grid/components/grid/index.ts';
  import type { GridListProps } from './grid-list.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { setGridListContext } from './grid-list.context.ts';
  import '@lostgradient/checkbox/components/checkbox/checkbox.css';
  import './grid-list.css';

  let { minColumnWidth, class: className, children, ...rest }: GridListProps = $props();

  const minWidth = $derived(minColumnWidth && minColumnWidth.length > 0 ? minColumnWidth : '16rem');
  const gridRest = $derived(rest as Omit<GridProps, 'children'>);

  // While any item is selected the list is "selecting": every item shows its checkbox, so a
  // second pick does not wait on a hover. The count is plain; only the boolean is state.
  let selectedCount = 0;
  let selecting = $state(false);
  setGridListContext({
    markSelected() {
      selectedCount += 1;
      selecting = true;
      return () => {
        selectedCount -= 1;
        selecting = selectedCount > 0;
      };
    },
  });
</script>

<Grid
  {...gridRest}
  as="ul"
  minItemWidth={minWidth}
  role="list"
  class={classNames('cinder-grid-list', className)}
  data-cinder-selecting={selecting ? '' : undefined}
>
  {@render children()}
</Grid>
