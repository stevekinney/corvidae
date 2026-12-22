<script lang="ts" module>
  export type {
    SelectGroup,
    SelectOption,
    SelectPresentation,
    SelectProps,
    SelectVariant,
    SelectWidth,
  } from './select.types.ts';
</script>

<script lang="ts" generics="T extends string = string">
  import type { SelectProps } from './select.types.ts';
  import SelectControl from './select-control.svelte';
  import SelectListbox from './select-listbox.svelte';

  let { value = $bindable(), presentation = 'native', ...props }: SelectProps<T> = $props();
</script>

<SelectControl
  {...props}
  bind:value
  SelectListbox={presentation === 'listbox' ? SelectListbox : undefined}
/>
