<script lang="ts" module>
  export type {
    ActionRowCurrentValue,
    ActionRowProps,
    ActionRowSelectedState,
  } from './action-row.types.ts';
</script>

<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { ActionRowProps } from './action-row.types.ts';
  import './action-row.css';

  let {
    selected = false,
    selectedState = 'pressed',
    currentValue = 'true',
    type = 'button',
    disabled,
    leading,
    title,
    description,
    meta,
    trailing,
    chevron = true,
    class: className,
    ...rest
  }: ActionRowProps = $props();

  const ariaPressed = $derived(selectedState === 'pressed' ? selected : undefined);
  const ariaCurrent = $derived(selectedState === 'current' && selected ? currentValue : undefined);
  const selectedDataAttribute = $derived(selected ? '' : undefined);
  const hasTrailing = $derived(Boolean(trailing) || chevron);
</script>

<button
  {...rest}
  {type}
  {disabled}
  class={classNames(
    'cinder-action-row',
    leading && 'cinder-action-row--has-leading',
    hasTrailing && 'cinder-action-row--has-trailing',
    className,
  )}
  data-cinder-selected={selectedDataAttribute}
  aria-pressed={ariaPressed}
  aria-current={ariaCurrent}
>
  <span class="cinder-action-row__layout">
    {#if leading}
      <span class="cinder-action-row__leading">
        {@render leading()}
      </span>
    {/if}
    <span class="cinder-action-row__body">
      <span class="cinder-action-row__title">
        {@render title()}
      </span>
      {#if description}
        <span class="cinder-action-row__description">{@render description()}</span>
      {/if}
      {#if meta}
        <span class="cinder-action-row__meta">{@render meta()}</span>
      {/if}
    </span>
    {#if hasTrailing}
      <span class="cinder-action-row__trailing">
        {#if trailing}{@render trailing()}{/if}
        {#if chevron}
          <ChevronRight class="cinder-action-row__chevron" aria-hidden="true" focusable="false" />
        {/if}
      </span>
    {/if}
  </span>
</button>
