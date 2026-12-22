<script lang="ts" generics="T extends string = string">
  import type { SelectProps } from './select.types.ts';
  import SelectControl from './select-control.svelte';

  let {
    value = $bindable(),
    ...props
  }: Omit<
    SelectProps<T>,
    'presentation' | 'groups' | 'leading' | 'footer' | 'valuePrefix' | 'sheetBelow'
  > = $props();
</script>

<SelectControl {...props} bind:value />
