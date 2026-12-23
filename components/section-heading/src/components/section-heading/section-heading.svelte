<script lang="ts" module>
  export type { SectionHeadingLevel, SectionHeadingProps } from './section-heading.types.ts';
</script>

<script lang="ts">
  import type { SectionHeadingLevel, SectionHeadingProps } from './section-heading.types.ts';
  import CompactActions from '@lostgradient/foundation/_internal/compact-actions.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import './section-heading.css';

  let {
    title,
    description,
    level = 2,
    class: className,
    label,
    actions,
    tabs,
    badge,
  }: SectionHeadingProps = $props();

  const headingTag = $derived(`h${level}` satisfies `h${SectionHeadingLevel}`);
  const badgeText = $derived(badge?.trim() ? badge : undefined);
</script>

<!--
  The badge lives inside the heading element so it is part of the heading's accessible name: it
  qualifies the section ("Seats 10/20 seats"), and beside the heading it would be dropped when
  navigating by headings. A Badge is a span, which is valid phrasing content in a heading. With no
  badge the title renders exactly as it did before: no wrapper span and no attribute.
-->
{#snippet titleContent()}
  {#if badgeText}
    <span class="cinder-section-heading__title-text">{title}</span>{' '}<Badge
      size="sm"
      variant="neutral">{badgeText}</Badge
    >
  {:else}
    {title}
  {/if}
{/snippet}

<div
  class={classNames('cinder-section-heading', className)}
  data-cinder-variant={actions && tabs ? 'actions-and-tabs' : undefined}
>
  <div class="cinder-section-heading__row">
    <div class="cinder-section-heading__primary">
      {#if label}
        <hgroup class="cinder-section-heading__hgroup">
          <p class="cinder-section-heading__label">{@render label()}</p>
          <svelte:element
            this={headingTag}
            class="cinder-section-heading__title"
            data-cinder-has-badge={badgeText ? '' : undefined}
            >{@render titleContent()}</svelte:element
          >
        </hgroup>
      {:else}
        <svelte:element
          this={headingTag}
          class="cinder-section-heading__title"
          data-cinder-has-badge={badgeText ? '' : undefined}
          >{@render titleContent()}</svelte:element
        >
      {/if}
      {#if description}
        <p class="cinder-section-heading__description">{description}</p>
      {/if}
    </div>
    {#if actions}
      <div class="cinder-section-heading__actions">
        <CompactActions>{@render actions()}</CompactActions>
      </div>
    {/if}
  </div>
  {#if tabs}
    <div class="cinder-section-heading__tabs">{@render tabs()}</div>
  {/if}
</div>
