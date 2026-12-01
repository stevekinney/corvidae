<script lang="ts" module>
  export type { GridListItemProps } from './grid-list-item.types.ts';
</script>

<script lang="ts">
  import type { GridListItemProps } from './grid-list-item.types.ts';
  import { classNames } from '../../utilities/class-names.ts';
  import { devWarn } from '../../utilities/dev-warn.ts';
  import { default as Checkbox } from '../checkbox/index.ts';
  import { getGridListContext } from '../grid-list/grid-list.context.ts';

  let {
    href,
    target,
    rel,
    class: className,
    selectable = false,
    selected = $bindable(false),
    onSelectedChange,
    highlighted = false,
    mediaBleed = false,
    subtitleLines,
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

  // The checkbox is named by the title, which is a snippet and so has no string to hand over:
  // `aria-labelledby` points at the title wrapper and the name follows whatever the title renders.
  const generatedId = $props.id();
  const titleId = `${generatedId}-title`;
  const gridList = getGridListContext();
  const isSelected = $derived(selectable && selected);
  // A clamp needs a positive whole number of lines; anything else leaves the subtitle unclamped.
  const clampedLines = $derived(
    subtitleLines !== undefined && Number.isInteger(subtitleLines) && subtitleLines >= 1
      ? subtitleLines
      : undefined,
  );

  // Tell the list while this item is selected, so it can show every checkbox.
  $effect(() => {
    if (!isSelected) return;
    return gridList?.markSelected();
  });

  $effect(() => {
    if (selectable && !title) {
      devWarn(
        '[cinder/GridListItem] A selectable item needs a `title`: it is the name of the selection checkbox.',
      );
    }
  });
</script>

<li
  {...rest}
  class={classNames('cinder-grid-list__item', className)}
  data-cinder-selected={isSelected ? '' : undefined}
  data-cinder-highlighted={highlighted ? '' : undefined}
  data-cinder-media-bleed={mediaBleed ? '' : undefined}
>
  {#if selectable}
    <!-- Above the stretched-link overlay, so a press toggles selection and does not follow the link. -->
    <div class="cinder-grid-list__select" data-cinder-stretched-link-escape>
      <Checkbox
        bind:checked={selected}
        onValueChange={(next) => onSelectedChange?.(next)}
        aria-labelledby={title ? titleId : undefined}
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
        <a class="cinder-grid-list__link" {href} {target} rel={composedRel}>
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
      data-cinder-subtitle-lines={clampedLines}
      style:--cinder-grid-list-subtitle-lines={clampedLines}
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
