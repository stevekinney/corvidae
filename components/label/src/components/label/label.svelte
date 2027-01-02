<script lang="ts" module>
  export type { LabelProps } from './label.types.ts';
</script>

<script lang="ts">
  import RequiredMarker from '@lostgradient/foundation/_internal/required-marker.svelte';
  import type { LabelProps } from './label.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import '@lostgradient/foundation/components/_field-label.css';
  import './label.css';

  let {
    for: forId,
    required = false,
    optional = false,
    disabled = false,
    class: className,
    children,
    ...rest
  }: LabelProps = $props();
</script>

<label
  for={forId}
  class={classNames('cinder-label', className)}
  data-disabled={disabled || undefined}
  {...rest}
>
  {@render children()}
  {#if required}
    <!-- A dot, with required conveyed by the control for assistive technology
         (_field-label.css). -->
    <RequiredMarker />
  {:else if optional}
    <span class="cinder-_optional-marker">Optional</span>
  {/if}
</label>
