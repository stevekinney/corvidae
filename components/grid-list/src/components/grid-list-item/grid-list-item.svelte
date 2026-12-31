<script lang="ts" module>
  export type { GridListItemProps } from './grid-list-item.types.ts';
</script>

<script lang="ts">
  import type { GridListItemProps } from './grid-list-item.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { default as Checkbox } from '@lostgradient/checkbox/components/checkbox/index.ts';
  import VisuallyHidden from '@lostgradient/visually-hidden/components/visually-hidden/visually-hidden.svelte';
  import { getGridListContext } from '../grid-list/grid-list.context.ts';

  let {
    href,
    target,
    rel,
    current = false,
    class: className,
    selectable = false,
    selected = $bindable(false),
    onSelectedChangeRequest,
    onSelectedChange,
    selectLabel = 'Select',
    highlighted = false,
    mediaBleed = false,
    subtitleLines,
    subtitleTooltip,
    image,
    title,
    subtitle,
    meta,
    actions,
    ...rest
  }: GridListItemProps = $props();

  /**
   * Compose `rel` for the stretched-link anchor.
   * When target matches "_blank" (case-insensitive), merge "noopener" and
   * "noreferrer" into whatever the consumer supplied, deduplicating tokens.
   */
  const composedRel = $derived.by(() => {
    const isBlank = target?.toLowerCase() === '_blank';
    if (!isBlank) return rel;
    const tokens = new Set((rel ?? '').split(/\s+/).filter(Boolean));
    tokens.add('noopener');
    tokens.add('noreferrer');
    return [...tokens].join(' ');
  });

  // The checkbox is named "Select <title>", so it does not share a name with the stretched link,
  // which is the title alone. The title is a snippet and so has no string to hand over:
  // `aria-labelledby` points at a visually hidden word beside the box and at the title wrapper, and
  // the name follows whatever the title renders.
  const generatedId = $props.id();
  const titleId = `${generatedId}-title`;
  const selectId = `${generatedId}-select`;
  const gridList = getGridListContext();
  const isSelected = $derived(selectable && selected);
  // Only a linked card can be current: `aria-current` belongs on the link.
  const currentValue = $derived(
    href === undefined || !title || !current ? undefined : current === true ? 'true' : current,
  );

  // Tell the list while this item is selected, so it can show every checkbox.
  $effect(() => {
    if (!isSelected) return;
    return gridList?.markSelected();
  });

  // A clamped subtitle never loses its end silently: with no `subtitleTooltip`, the card's native
  // tooltip carries the subtitle's whole text, so a pointer can always read what the clamp cut.
  function tooltipFullSubtitle(node: HTMLElement) {
    if (subtitleLines === undefined || subtitleTooltip !== undefined) return;
    const card = node.closest('li');
    const text = node.textContent?.trim();
    if (!card || !text || card.hasAttribute('title')) return;
    card.setAttribute('title', text);
    return () => card.removeAttribute('title');
  }

  $effect(() => {
    if (selectable && !title) {
      devWarn(
        '[cinder/GridListItem] A selectable item needs a `title`: it names the selection checkbox.',
      );
    }
  });
</script>

<!-- One native tooltip on the card, as GroupedListItem draws it: a linked card's cover lies over the subtitle, so a tooltip on the subtitle could never be reached. -->
<li
  {...rest}
  class={classNames('cinder-grid-list__item', className)}
  title={subtitleTooltip}
  data-cinder-selected={isSelected ? '' : undefined}
  data-cinder-current={currentValue === undefined ? undefined : ''}
  data-cinder-highlighted={highlighted ? '' : undefined}
  data-cinder-media-bleed={mediaBleed ? '' : undefined}
>
  {#if selectable}
    <!-- Above the stretched-link overlay, so a press toggles selection and does not follow the link. -->
    <div class="cinder-grid-list__select" data-cinder-stretched-link-escape>
      <VisuallyHidden id={selectId}>{selectLabel}</VisuallyHidden>
      <Checkbox
        bind:checked={selected}
        onCheckedChangeRequest={(next) => onSelectedChangeRequest?.(next)}
        onCheckedChange={(next) => onSelectedChange?.(next)}
        aria-labelledby={title ? `${selectId} ${titleId}` : selectId}
      />
    </div>
  {/if}
  {#if image}
    <div class="cinder-grid-list__image">
      {@render image()}
    </div>
  {/if}
  {#if title}
    <div class="cinder-grid-list__title" id={selectable ? titleId : undefined}>
      {#if href !== undefined}
        <a
          class="cinder-grid-list__link"
          {href}
          {target}
          rel={composedRel}
          aria-current={currentValue}
        >
          {@render title()}
        </a>
      {:else}
        {@render title()}
      {/if}
    </div>
  {/if}
  {#if subtitle}
    <div
      class="cinder-grid-list__subtitle"
      data-cinder-subtitle-lines={subtitleLines}
      style:--cinder-grid-list-subtitle-lines={subtitleLines}
      {@attach tooltipFullSubtitle}
    >
      {@render subtitle()}
    </div>
  {/if}
  {#if meta}
    <div class="cinder-grid-list__meta">
      {@render meta()}
    </div>
  {/if}
  {#if actions}
    <div class="cinder-grid-list__actions">
      {@render actions()}
    </div>
  {/if}
</li>
