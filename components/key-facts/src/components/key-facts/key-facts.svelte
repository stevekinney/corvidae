<script lang="ts" module>
  export type { KeyFact, KeyFactsProps } from './key-facts.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import Link from '@lostgradient/link/components/link/link.svelte';
  import type { KeyFact, KeyFactsProps } from './key-facts.types.ts';
  import './key-facts.css';

  let { items, label, labelsVisible = false, class: className, ...rest }: KeyFactsProps = $props();

  // A fact a sighted reader cannot tell the kind of: no icon, and no drawn label.
  const unexplained = $derived(
    items.filter((fact) => !fact.icon && !(labelsVisible && fact.label)).length,
  );

  const valueClass = (fact: KeyFact) =>
    classNames('cinder-key-facts__value', fact.monospace && 'cinder-key-facts__monospace');

  $effect(() => {
    if (unexplained > 0) {
      devWarn(
        `[cinder/KeyFacts] ${unexplained} fact(s) have neither an icon nor a visible label, so a sighted reader sees a bare string. Give each fact an \`icon\`, or set \`labelsVisible\` and a \`label\` on each.`,
      );
    }
  });
</script>

{#snippet value(fact: KeyFact)}
  {#if fact.href}
    <!-- A link in a row of muted text is marked by more than its hue, so it keeps an underline. -->
    <Link href={fact.href} underline="always" class={valueClass(fact)}>{fact.value}</Link>
  {:else}
    <span class={valueClass(fact)}>{fact.value}</span>
  {/if}
{/snippet}

<ul
  {...rest}
  class={classNames('cinder-key-facts', className)}
  aria-label={label}
  data-cinder-labels-visible={labelsVisible ? '' : undefined}
>
  {#each items as fact, index (index)}
    {#if !fact.icon && fact.label && labelsVisible}
      <!-- One run of text, so a fact longer than its row wraps like a sentence. The space is a span of
           no width: it lets the line break there, and the label's margin draws the gap. -->
      <li class="cinder-key-facts__item cinder-key-facts__item--text">
        <span class="cinder-key-facts__label">{fact.label}</span><span
          class="cinder-key-facts__space">{' '}</span
        >{@render value(fact)}
      </li>
    {:else}
      <li class="cinder-key-facts__item">
        {#if fact.icon}
          <span class="cinder-key-facts__icon" aria-hidden="true">{@render fact.icon()}</span>
        {/if}
        {#if fact.label && labelsVisible}
          <span class="cinder-key-facts__label">{fact.label}</span>
        {:else if fact.label}
          <span class="cinder-sr-only">{`${fact.label}: `}</span>
        {/if}
        {@render value(fact)}
      </li>
    {/if}
  {/each}
</ul>
