<script lang="ts" module>
  export type {
    SelectableRowCurrentValue,
    SelectableRowDensity,
    SelectableRowLayout,
    SelectableRowProps,
    SelectableRowSchemaProps,
    SelectableRowSelectedState,
  } from './selectable-row.types.ts';
</script>

<script lang="ts">
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

  import { ChevronRight } from '@lostgradient/foundation/components/icons/index.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { SelectableRowProps } from './selectable-row.types.ts';
  import './selectable-row.css';

  let {
    density = 'comfortable',
    layout = 'default',
    clampDescription = true,
    selected = false,
    selectedIndicator = 'bar',
    opensDetail = false,
    selectedState = 'pressed',
    href,
    currentValue = 'true',
    type = 'button',
    leading,
    title,
    description,
    status,
    time,
    meta,
    trailingActions,
    class: className,
    style,
    ...rest
  }: SelectableRowProps = $props();

  const showsArrow = $derived(opensDetail && layout === 'default' && !trailingActions);
  const isLink = $derived(href !== undefined);
  const selectedDataAttribute = $derived(selected ? '' : undefined);
  const ariaPressed = $derived(!isLink && selectedState === 'pressed' ? selected : undefined);
  const ariaCurrent = $derived(
    selected && (isLink || selectedState === 'current') ? currentValue : undefined,
  );
  const anchorAttributes = $derived(rest as Omit<HTMLAnchorAttributes, 'class' | 'href' | 'style'>);
  const buttonAttributes = $derived(rest as Omit<HTMLButtonAttributes, 'class' | 'style' | 'type'>);
  const resolvedRel = $derived.by(() => {
    if (!isLink) return undefined;

    const consumerTokens = (anchorAttributes.rel ?? '').split(/\s+/).filter(Boolean);
    const seen = new Set<string>();
    const merged: string[] = [];

    for (const token of consumerTokens) {
      const normalizedToken = token.toLowerCase();
      if (!seen.has(normalizedToken)) {
        seen.add(normalizedToken);
        merged.push(token);
      }
    }

    if (anchorAttributes.target?.toLowerCase() === '_blank') {
      for (const token of ['noopener', 'noreferrer']) {
        if (!seen.has(token)) {
          seen.add(token);
          merged.push(token);
        }
      }
    }

    return merged.length > 0 ? merged.join(' ') : undefined;
  });
</script>

<div
  class={classNames(
    'cinder-selectable-row',
    layout === 'status' && 'cinder-selectable-row--status-layout',
    leading && 'cinder-selectable-row--has-leading',
    trailingActions && 'cinder-selectable-row--has-trailing-actions',
    showsArrow && 'cinder-selectable-row--opens-detail',
    className,
  )}
  {style}
  data-cinder-density={density}
  data-cinder-selected={selectedDataAttribute}
  data-cinder-selected-indicator={selected && selectedIndicator === 'tint' ? 'tint' : undefined}
>
  {#snippet primaryContent()}
    {#if layout === 'status'}
      {#if status || leading}
        <span
          class={classNames(
            'cinder-selectable-row__status',
            leading && 'cinder-selectable-row__status--has-leading',
          )}
        >
          {#if leading}<span class="cinder-selectable-row__leading">{@render leading()}</span>{/if}
          {#if status}{@render status()}{/if}
        </span>
      {/if}
      <span class="cinder-selectable-row__title">{@render title()}</span>
      {#if time}<span class="cinder-selectable-row__time">{@render time()}</span>{/if}
      {#if description}
        <span
          class="cinder-selectable-row__description"
          data-cinder-clamp={clampDescription ? '' : undefined}>{@render description()}</span
        >
      {/if}
      {#if meta}<span class="cinder-selectable-row__meta">{@render meta()}</span>{/if}
    {:else}
      {#if leading}
        <span class="cinder-selectable-row__leading">{@render leading()}</span>
      {/if}
      <span class="cinder-selectable-row__body">
        <span class="cinder-selectable-row__title">{@render title()}</span>
        {#if description}
          <span
            class="cinder-selectable-row__description"
            data-cinder-clamp={clampDescription ? '' : undefined}>{@render description()}</span
          >
        {/if}
        {#if meta}<span class="cinder-selectable-row__meta">{@render meta()}</span>{/if}
      </span>
    {/if}
    {#if showsArrow}
      <span class="cinder-selectable-row__arrow" aria-hidden="true"><ChevronRight size={16} /></span
      >
    {/if}
  {/snippet}
  {#if isLink}
    <a
      {...anchorAttributes}
      class="cinder-selectable-row__primary"
      {href}
      rel={resolvedRel}
      aria-current={ariaCurrent}
    >
      {@render primaryContent()}
    </a>
  {:else}
    <button
      {...buttonAttributes}
      class="cinder-selectable-row__primary"
      {type}
      aria-pressed={ariaPressed}
      aria-current={ariaCurrent}
    >
      {@render primaryContent()}
    </button>
  {/if}

  {#if trailingActions}
    <div class="cinder-selectable-row__trailing-actions">
      {@render trailingActions()}
    </div>
  {/if}
</div>
