<script lang="ts" module>
  export type { GridColumns, GridProps } from './grid.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { GridProps } from './grid.types.ts';
  import './grid.css';

  let {
    columns,
    gap,
    rowGap,
    columnGap,
    narrowCollapseEnabled = false,
    minItemWidth,
    as = 'div',
    class: customClassName,
    children,
    ...rest
  }: GridProps = $props();

  /**
   * Splits a two-value `gap` such as `"1rem 2rem"` (row, then column) at the spaces that sit
   * outside parentheses, so `var()` and `calc()` values stay whole. `row-gap` and `column-gap` each
   * take one value, so passing the pair to both would make each invalid and collapse the gap to 0.
   */
  function splitGap(value: string | undefined): [string | undefined, string | undefined] {
    if (typeof value !== 'string') return [value, value];
    const parts: string[] = [];
    let depth = 0;
    let current = '';
    for (const character of value.trim()) {
      if (character === '(') depth += 1;
      if (character === ')') depth = Math.max(0, depth - 1);
      if (/\s/.test(character) && depth === 0) {
        if (current) parts.push(current);
        current = '';
      } else {
        current += character;
      }
    }
    if (current) parts.push(current);
    if (parts.length === 2) return [parts[0], parts[1]];
    return [value, value];
  }

  const gapPair = $derived(splitGap(gap));

  const resolvedMinItemWidth = $derived(
    typeof minItemWidth === 'string' && minItemWidth.length > 0 ? minItemWidth : undefined,
  );

  const resolvedColumns = $derived.by(() => {
    if (resolvedMinItemWidth) {
      return 'repeat(auto-fill, minmax(min(var(--cinder-grid-min-item-width), 100%), 1fr))';
    }

    if (typeof columns === 'number') {
      if (!Number.isInteger(columns) || columns < 1) return undefined;
      return `repeat(${columns}, minmax(0, 1fr))`;
    }
    if (typeof columns === 'string' && columns.length > 0) return columns;
    return undefined;
  });
</script>

<svelte:element
  this={as}
  {...rest}
  class={classNames('cinder-grid', customClassName)}
  data-cinder-collapse={narrowCollapseEnabled ? '' : undefined}
  style:--cinder-grid-columns={resolvedColumns}
  style:--cinder-grid-row-gap={rowGap ?? gapPair[0]}
  style:--cinder-grid-column-gap={columnGap ?? gapPair[1]}
  style:--cinder-grid-min-item-width={resolvedMinItemWidth}
>
  {@render children?.()}
</svelte:element>
