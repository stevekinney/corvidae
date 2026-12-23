<script lang="ts" module>
  export type { KeyFact, KeyFactsProps } from './key-facts.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import Link from '@lostgradient/link/components/link/link.svelte';
  import type { KeyFactsProps } from './key-facts.types.ts';
  import './key-facts.css';

  let { items, label, labelsVisible = false, class: className, ...rest }: KeyFactsProps = $props();

  // A fact a sighted reader cannot tell the kind of: no icon, and no drawn label.
  const unexplained = $derived(
    items.filter((fact) => !fact.icon && !(labelsVisible && fact.label)).length,
  );

  $effect(() => {
    if (unexplained > 0) {
      devWarn(
        `[cinder/KeyFacts] ${unexplained} fact(s) have neither an icon nor a visible label, so a sighted reader sees a bare string. Give each fact an \`icon\`, or set \`labelsVisible\` and a \`label\` on each.`,
      );
    }
  });
</script>

<ul
  {...rest}
  class={classNames('cinder-key-facts', className)}
  aria-label={label}
  data-cinder-labels-visible={labelsVisible ? '' : undefined}
>
  {#each items as fact, index (index)}
    <li class="cinder-key-facts__item">
      {#if fact.icon}
        <span class="cinder-key-facts__icon" aria-hidden="true">{@render fact.icon()}</span>
      {/if}
      {#if fact.label && labelsVisible}
        <span class="cinder-key-facts__label">{fact.label}</span>
      {:else if fact.label}
        <span class="cinder-sr-only">{`${fact.label}: `}</span>
      {/if}
      {#if fact.href}
        <!-- A link in a row of muted text is marked by more than its hue, so it keeps an underline. -->
        <Link href={fact.href} underline="always" class="cinder-key-facts__value">{fact.value}</Link
        >
      {:else}
        <span class="cinder-key-facts__value">{fact.value}</span>
      {/if}
    </li>
  {/each}
</ul>
