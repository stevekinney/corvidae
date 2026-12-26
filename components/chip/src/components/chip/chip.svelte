<script lang="ts" module>
  export type {
    ChipDensity,
    ChipDisplayProps,
    ChipMode,
    ChipProps,
    ChipRemovableProps,
    ChipSize,
    ChipToggleProps,
    ChipVariant,
  } from './chip.types.ts';
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import X from '@lucide/svelte/icons/x';
  import type { ChipProps, ChipToggleProps } from './chip.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './chip.css';

  // Destructured, not read from one `props` object: the playground's props table takes each prop and
  // its default from here.
  let {
    mode = 'display',
    label,
    variant = 'neutral',
    brandColor,
    breakable = false,
    size = 'md',
    density,
    suggested = false,
    leadingIcon,
    pressed,
    onPressedChange,
    disabled = false,
    onRemove,
    removeAriaLabel,
    class: customClassName,
    ...rest
  }: ChipProps = $props();

  // An empty `aria-label` would override the accessible name without giving one (ARIA §4.3).
  const ariaLabel = $derived(nonEmpty(rest['aria-label']));
  const removeLabel = $derived(nonEmpty(removeAriaLabel) ?? `Remove ${label}`);

  function nonEmpty(value: string | null | undefined): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
  }

  // The toggle replaces the caller's `onclick` with a handler that runs it first.
  const consumerOnClick = $derived((rest as ChipToggleProps).onclick);
</script>

<!-- The icon and the label. A breakable chip with an icon groups them, so the icon sits on the
     label's first line while the chip centers the pair. -->
{#snippet content()}
  {#if breakable && leadingIcon}
    <span class="cinder-chip__content">{@render iconAndLabel()}</span>
  {:else}
    {@render iconAndLabel()}
  {/if}
{/snippet}

{#snippet iconAndLabel()}
  {#if leadingIcon}
    <span class="cinder-chip__icon" aria-hidden="true">{@render leadingIcon()}</span>
  {/if}
  <!-- A sighted person sees the suggestion by a glyph, not by colour alone (WCAG 1.4.1). The glyph
       is inline in the label, not a flex item of its own: a flex container takes its baseline
       from its first item, so a glyph ahead of the label moved the chip off the line it sits on. -->
  <span class="cinder-chip__label"
    >{#if suggested}<span class="cinder-chip__suggested-mark" aria-hidden="true"
        ><Sparkles class="cinder-icon-xs" aria-hidden="true" /></span
      ><span class="cinder-sr-only">{'Suggested: '}</span>{/if}{label}</span
  >
{/snippet}

{#if mode === 'toggle'}
  <button
    {...rest}
    type="button"
    data-cinder-mode="toggle"
    data-cinder-variant={variant}
    data-cinder-size={size}
    data-cinder-density={density === 'toolbar' ? 'toolbar' : undefined}
    data-cinder-breakable={breakable || undefined}
    data-cinder-suggested={suggested ? '' : undefined}
    style:--_cinder-chip-brand-color={brandColor}
    class={classNames('cinder-chip', customClassName)}
    aria-pressed={pressed}
    aria-label={ariaLabel}
    {disabled}
    onclick={(event) => {
      if (disabled) return;
      consumerOnClick?.(event);
      if (!event.defaultPrevented) {
        onPressedChange?.(!pressed);
      }
    }}
  >
    {#if pressed}
      <!-- A selected toggle chip shows a check before its label, so selection is not carried by
           colour alone; `aria-pressed` is what assistive technology reads. -->
      <span class="cinder-chip__check" aria-hidden="true"
        ><Check class="cinder-icon-xs" aria-hidden="true" /></span
      >
    {/if}
    {@render content()}
  </button>
{:else if mode === 'removable'}
  <span
    {...rest}
    role="group"
    aria-label={ariaLabel ?? label}
    data-cinder-mode="removable"
    data-cinder-variant={variant}
    data-cinder-size={size}
    data-cinder-density={density === 'toolbar' ? 'toolbar' : undefined}
    data-cinder-breakable={breakable || undefined}
    data-cinder-suggested={suggested ? '' : undefined}
    data-cinder-disabled={disabled || undefined}
    aria-disabled={disabled || undefined}
    style:--_cinder-chip-brand-color={brandColor}
    class={classNames('cinder-chip', customClassName)}
  >
    {@render content()}
    <button
      type="button"
      class="cinder-chip__remove"
      aria-label={removeLabel}
      {disabled}
      onclick={() => {
        if (!disabled) onRemove?.();
      }}
    >
      <X class="cinder-chip__remove-icon" aria-hidden="true" />
    </button>
  </span>
{:else}
  <span
    {...rest}
    data-cinder-mode="display"
    data-cinder-variant={variant}
    data-cinder-size={size}
    data-cinder-density={density === 'toolbar' ? 'toolbar' : undefined}
    data-cinder-breakable={breakable || undefined}
    data-cinder-suggested={suggested ? '' : undefined}
    style:--_cinder-chip-brand-color={brandColor}
    class={classNames('cinder-chip', customClassName)}
  >
    {@render content()}
  </span>
{/if}
