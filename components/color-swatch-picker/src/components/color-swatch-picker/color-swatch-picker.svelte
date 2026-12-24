<script lang="ts" module>
  export type { ColorSwatch, ColorSwatchPickerProps } from './color-swatch-picker.types.ts';
</script>

<script lang="ts">
  import type { ColorSwatch, ColorSwatchPickerProps } from './color-swatch-picker.types.ts';
  import { tick } from 'svelte';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import {
    hasAlpha,
    pickContrastColor,
  } from '@lostgradient/foundation/utilities/color-luminance.ts';
  import { handleRovingKeydown } from '@lostgradient/foundation/utilities/roving-tabindex.ts';
  import Check from '@lucide/svelte/icons/check';
  import './color-swatch-picker.css';

  const labelId = $props.id();

  let {
    value = $bindable(''),
    colors,
    shape = 'circle',
    size = 'md',
    layout = 'grid',
    disabled = false,
    label,
    labelVisible = false,
    class: className,
    onValueChange,
    indicator,
  }: ColorSwatchPickerProps = $props();

  const selected = $derived(value);

  /** What selection, duplicate removal, keys, focus and `onValueChange` know a swatch by. */
  const identityOf = (swatch: ColorSwatch): string => swatch.value ?? swatch.color;

  // Deduplicate swatches by identity (first occurrence wins) so the keyed {#each}
  // never receives duplicate keys and Svelte cannot throw each_key_duplicate.
  // A dev warning is emitted when duplicates are found so the data author can fix
  // their input, but the component continues to render the deduplicated list.
  const renderableColors = $derived.by(() => {
    const seen = new Set<string>();
    const result: ColorSwatch[] = [];
    let hasDuplicates = false;
    for (const swatch of colors) {
      if (seen.has(identityOf(swatch))) {
        hasDuplicates = true;
      } else {
        seen.add(identityOf(swatch));
        result.push(swatch);
      }
    }
    if (hasDuplicates) {
      devWarn(
        '[ColorSwatchPicker] Duplicate color values detected in palette (a swatch is identified ' +
          'by its `value`, or its `color` without one). Only the first matching swatch will be ' +
          'shown as selected. Duplicates were removed.',
      );
    }
    return result;
  });

  // Track focus by identity rather than array index, so a palette refresh
  // (equivalent fresh array, reorder, insertion, or removal elsewhere in the list)
  // never strands focus on the wrong swatch. null = derive from selection.
  let userFocusValue = $state<string | null>(null);

  const effectiveFocusIndex = $derived.by(() => {
    if (renderableColors.length === 0) return -1;

    // 1. User-driven focus if its swatch still exists and is not item-disabled.
    if (userFocusValue !== null) {
      const focusedIndex = renderableColors.findIndex((s) => identityOf(s) === userFocusValue);
      if (focusedIndex !== -1 && !renderableColors[focusedIndex]?.disabled) {
        return focusedIndex;
      }
    }

    // 2. Currently selected swatch if it exists and is not item-disabled.
    const selectedIndex = renderableColors.findIndex((s) => identityOf(s) === selected);
    if (selectedIndex !== -1 && !renderableColors[selectedIndex]?.disabled) {
      return selectedIndex;
    }

    // 3. First non-item-disabled option.
    const firstEnabled = renderableColors.findIndex((s) => !s.disabled);
    if (firstEnabled !== -1) return firstEnabled;

    // 4. First option in DOM order (ensures the control always has a tab stop).
    return 0;
  });

  // DOM refs for focusing after keyboard navigation.
  let liRefs: (HTMLLIElement | null)[] = $state([]);

  // Index of the first swatch (by DOM order) matching `selected` — for aria-selected.
  const selectedIndex = $derived(renderableColors.findIndex((s) => identityOf(s) === selected));

  function isItemDisabledForRoving(index: number): boolean {
    return renderableColors[index]?.disabled === true;
  }

  function isInteractive(index: number): boolean {
    return !disabled && !renderableColors[index]?.disabled;
  }

  function selectSwatch(index: number): void {
    if (!isInteractive(index)) return;
    const swatch = renderableColors[index];
    if (!swatch) return;
    value = identityOf(swatch);
    onValueChange?.(identityOf(swatch));
  }

  async function handleKeydown(event: KeyboardEvent): Promise<void> {
    if (disabled) return;

    const { key } = event;

    if (key === 'Enter' || key === ' ') {
      if (effectiveFocusIndex < 0) return;
      event.preventDefault();
      selectSwatch(effectiveFocusIndex);
      return;
    }

    const newIndex = handleRovingKeydown(event, effectiveFocusIndex, renderableColors.length, {
      vertical: true,
      horizontal: layout === 'grid',
      isDisabled: isItemDisabledForRoving,
    });

    if (newIndex !== null) {
      event.preventDefault();
      if (newIndex !== effectiveFocusIndex) {
        const target = renderableColors[newIndex];
        userFocusValue = target ? identityOf(target) : null;
        await tick();
        liRefs[newIndex]?.focus();
      }
    }
  }

  function handleClick(index: number): void {
    if (!isInteractive(index)) return;
    const target = renderableColors[index];
    userFocusValue = target ? identityOf(target) : null;
    selectSwatch(index);
  }
</script>

{#snippet swatchList()}
  <ul
    role="listbox"
    aria-label={labelVisible ? undefined : label}
    aria-labelledby={labelVisible ? `${labelId}-label` : undefined}
    aria-disabled={disabled ? 'true' : undefined}
    aria-orientation={layout === 'stack' ? 'vertical' : undefined}
    class={classNames('cinder-color-swatch-picker', className)}
    data-cinder-size={size}
    data-cinder-shape={shape}
    data-cinder-layout={layout}
    onkeydown={handleKeydown}
  >
    {#each renderableColors as swatch, index (identityOf(swatch))}
      {const isSelected = $derived(index === selectedIndex)}
      {const isDisabled = $derived(swatch.disabled === true)}
      {const contrastColor = $derived(pickContrastColor(swatch.color))}
      {const secondary = $derived(swatch.secondaryColor)}
      {const alpha = $derived(
        hasAlpha(swatch.color) || (secondary !== undefined && hasAlpha(secondary)),
      )}
      {const colorText = $derived(secondary ? `${swatch.color}, ${secondary}` : swatch.color)}
      <!--
      Listbox pattern: keyboard activation (Enter/Space) and roving navigation
      are handled once on the role="listbox" container above, where the focused
      role="option" delegates its keydown by bubbling. Per-option click is a
      pointer convenience, so the colocated-keydown lint rule is a false positive.
    -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        role="option"
        aria-selected={isSelected}
        aria-label={swatch.name
          ? secondary
            ? swatch.name
            : `${swatch.name}, ${swatch.color}`
          : colorText}
        aria-disabled={disabled || isDisabled ? 'true' : undefined}
        tabindex={index === effectiveFocusIndex ? 0 : -1}
        class="cinder-color-swatch-picker__swatch"
        data-cinder-selected={isSelected ? '' : undefined}
        data-cinder-disabled={isDisabled ? '' : undefined}
        data-cinder-alpha={alpha ? '' : undefined}
        data-cinder-two-tone={secondary ? '' : undefined}
        style:--swatch-color={swatch.color}
        style:--swatch-secondary-color={secondary}
        bind:this={liRefs[index]}
        onclick={() => handleClick(index)}
      >
        {#if isSelected}
          <span
            class="cinder-color-swatch-picker__indicator"
            style="color: {contrastColor}; --_cinder-swatch-halo: {contrastColor === 'black'
              ? 'white'
              : 'black'}"
          >
            {#if indicator}
              {@render indicator({ swatch, contrastColor })}
            {:else}
              <Check aria-hidden="true" />
            {/if}
          </span>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

{#if labelVisible}
  <div class="cinder-color-swatch-picker-field">
    <span id={`${labelId}-label`} class="cinder-color-swatch-picker__label">{label}</span>
    {@render swatchList()}
  </div>
{:else}
  {@render swatchList()}
{/if}
