<script lang="ts" module>
  export type {
    ContactMethodItem,
    ContactMethodsHeadingLevel,
    ContactMethodsLayout,
    ContactMethodsProps,
  } from './contact-methods.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import FeaturedIcon from '@lostgradient/featured-icon/components/featured-icon/featured-icon.svelte';
  import Link from '@lostgradient/link/components/link/link.svelte';

  import type { ContactMethodItem, ContactMethodsProps } from './contact-methods.types.ts';
  import './contact-methods.css';

  let {
    items,
    layout = 'list',
    headingLevel = 3,
    class: customClassName,
    ...rest
  }: ContactMethodsProps = $props();

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const tag = $derived(
    `h${Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3}`,
  );

  // Keyed lists throw on a repeated key, so a repeated id keeps only its first item.
  const renderableItems = $derived.by(() => {
    const seen = new Set<string>();
    const result: ContactMethodItem[] = [];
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
        '[cinder/ContactMethods] Duplicate item ids detected. Each id must be unique. Duplicates were removed; only the first item with each id is shown.',
      );
    }
    return result;
  });
</script>

{#if renderableItems.length > 0}
  <div
    {...rest}
    class={classNames('cinder-contact-methods', customClassName)}
    data-cinder-layout={layout === 'grid' ? 'grid' : undefined}
  >
    <ul class="cinder-contact-methods__list">
      {#each renderableItems as item (item.id)}
        {const Icon = $derived(item.icon)}
        <li class="cinder-contact-methods__item">
          <!-- A tile is drawn only for a real icon, so data that cannot carry a component, such as
               JSON, still renders its text. -->
          {#if Icon}
            <FeaturedIcon class="cinder-contact-methods__icon" icon={Icon} size="md" />
          {/if}
          <div class="cinder-contact-methods__text">
            <svelte:element this={tag} class="cinder-contact-methods__title"
              >{item.title}</svelte:element
            >
            {#if item.description}
              <p class="cinder-contact-methods__description">{item.description}</p>
            {/if}
            <p class="cinder-contact-methods__value">
              {#if item.href}<Link href={item.href}>{item.value}</Link>{:else}{item.value}{/if}
            </p>
          </div>
        </li>
      {/each}
    </ul>
  </div>
{/if}
