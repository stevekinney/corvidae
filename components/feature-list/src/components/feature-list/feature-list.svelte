<script lang="ts" module>
  export type {
    FeatureListColumns,
    FeatureListHeadingLevel,
    FeatureListIconStyle,
    FeatureListItem,
    FeatureListLink,
    FeatureListPresentation,
    FeatureListProps,
  } from './feature-list.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import FeaturedIcon from '@lostgradient/featured-icon/components/featured-icon/featured-icon.svelte';
  import Link from '@lostgradient/link/components/link/link.svelte';
  import VisuallyHidden from '@lostgradient/visually-hidden/components/visually-hidden/visually-hidden.svelte';

  import type { FeatureListItem, FeatureListProps } from './feature-list.types.ts';
  import './feature-list.css';

  let {
    items,
    presentation = 'grid',
    columns = 3,
    iconStyle = 'tile',
    headingLevel = 3,
    class: customClassName,
    ...rest
  }: FeatureListProps = $props();

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const tag = $derived(
    `h${Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3}`,
  );

  // Keyed lists throw on a repeated key, so a repeated id keeps only its first item.
  const renderableItems = $derived.by(() => {
    const seen = new Set<string>();
    const result: FeatureListItem[] = [];
    let hasDuplicates = false;
    for (const item of Array.isArray(items) ? items : []) {
      if (seen.has(item.id)) {
        hasDuplicates = true;
      } else {
        seen.add(item.id);
        result.push(item);
      }
    }
    if (hasDuplicates) {
      devWarn(
        '[cinder/FeatureList] Duplicate item ids detected. Each id must be unique. Duplicates were removed; only the first item with each id is shown.',
      );
    }
    return result;
  });

  const isList = $derived(presentation === 'list');
  const columnCount = $derived(columns === 2 || columns === 4 ? columns : 3);
</script>

{#snippet itemLink(item: FeatureListItem)}
  {#if item.links?.length}
    <ul class="cinder-feature-list__links">
      <!-- Unkeyed: two entries may share a label and a URL. -->
      {#each item.links as link}
        <li>
          <Link href={link.href}
            >{link.label}<VisuallyHidden>{` about ${item.title}`}</VisuallyHidden></Link
          >
        </li>
      {/each}
    </ul>
  {:else if item.href}
    <p class="cinder-feature-list__link">
      <Link href={item.href}
        >{item.linkLabel ?? 'Learn more'}<VisuallyHidden>{` about ${item.title}`}</VisuallyHidden
        ></Link
      >
    </p>
  {/if}
{/snippet}

<div
  {...rest}
  class={classNames('cinder-feature-list', customClassName)}
  data-cinder-presentation={isList ? 'list' : undefined}
  data-cinder-columns={isList ? undefined : columnCount}
  data-cinder-icon-style={iconStyle === 'inline' ? 'inline' : undefined}
>
  <ul class="cinder-feature-list__list">
    {#each renderableItems as item (item.id)}
      <li class="cinder-feature-list__item">
        {#if item.icon && iconStyle !== 'inline'}
          <FeaturedIcon class="cinder-feature-list__icon" size="md"
            >{@render item.icon()}</FeaturedIcon
          >
        {/if}
        <div class="cinder-feature-list__text">
          <svelte:element this={tag} class="cinder-feature-list__title">
            {#if item.icon && iconStyle === 'inline'}
              <span class="cinder-feature-list__icon" aria-hidden="true">{@render item.icon()}</span
              >
            {/if}{#if item.titleHref}<Link href={item.titleHref} color="inherit" underline="hover"
                >{item.title}</Link
              >{:else}{item.title}{/if}</svelte:element
          >
          <span class="cinder-feature-list__description">{item.description}</span>
          {@render itemLink(item)}
        </div>
      </li>
    {/each}
  </ul>
</div>
