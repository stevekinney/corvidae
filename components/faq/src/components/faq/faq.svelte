<script lang="ts" module>
  export type {
    FaqColumns,
    FaqHeadingLevel,
    FaqItem,
    FaqLayout,
    FaqPresentation,
    FaqProps,
  } from './faq.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import AccordionItem from '@lostgradient/accordion/components/accordion-item/accordion-item.svelte';
  import Accordion from '@lostgradient/accordion/components/accordion/accordion.svelte';

  import type { FaqItem, FaqProps } from './faq.types.ts';
  import './faq.css';

  let {
    items,
    presentation = 'accordion',
    multiple = false,
    columns = 1,
    layout = 'stacked',
    headingLevel = 3,
    class: customClassName,
    ...rest
  }: FaqProps = $props();

  let expandedIds = $state<string[]>([]);

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const level = $derived(
    Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3,
  );
  const tag = $derived(`h${level}`);

  // Keyed lists throw on a repeated key, so a repeated id keeps only its first item.
  const renderableItems = $derived.by(() => {
    const seen = new Set<string>();
    const result: FaqItem[] = [];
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
        '[cinder/Faq] Duplicate item ids detected. Each id must be unique. Duplicates were removed; only the first item with each id is shown.',
      );
    }
    return result;
  });

  const isList = $derived(presentation === 'list');
  const sideBySide = $derived(isList && layout === 'side-by-side');
  // Side by side is one row per item, so it has no columns.
  const columnCount = $derived(
    isList && !sideBySide && (columns === 2 || columns === 3) ? columns : 1,
  );
</script>

{#if isList}
  <div
    {...rest}
    class={classNames('cinder-faq', customClassName)}
    data-cinder-presentation="list"
    data-cinder-layout={sideBySide ? 'side-by-side' : undefined}
    data-cinder-columns={columnCount > 1 ? columnCount : undefined}
  >
    <ul class="cinder-faq__list">
      {#each renderableItems as item (item.id)}
        <li class="cinder-faq__item">
          <svelte:element this={tag} class="cinder-faq__question">{item.question}</svelte:element>
          <p class="cinder-faq__answer">{item.answer}</p>
        </li>
      {/each}
    </ul>
  </div>
{:else}
  <div
    {...rest}
    class={classNames('cinder-faq', customClassName)}
    data-cinder-presentation="accordion"
  >
    <Accordion {multiple} headingLevel={level as 2 | 3 | 4 | 5 | 6} bind:expandedIds>
      {#each renderableItems as item (item.id)}
        <AccordionItem id={item.id} title={item.question}>
          <p class="cinder-faq__answer">{item.answer}</p>
        </AccordionItem>
      {/each}
    </Accordion>
  </div>
{/if}
