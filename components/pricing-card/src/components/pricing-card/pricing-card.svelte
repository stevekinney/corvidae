<script lang="ts" module>
  export type { PricingCardProps } from './pricing-card.types.ts';
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import { splitPrice } from '@lostgradient/foundation/utilities/split-price.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import type { PricingCardProps } from './pricing-card.types.ts';
  import './pricing-card.css';

  let {
    name,
    price,
    period,
    description,
    headingLevel = 3,
    features,
    callToActionLabel,
    onPlanSelect,
    href,
    formAction,
    loadingStatus = 'Submitting…',
    selectedLabel = 'Selected',
    target,
    rel,
    caveat,
    selected = false,
    featured = false,
    featuredLabel = 'Most popular',
    class: className,
    ...rest
  }: PricingCardProps = $props();

  const submission = createFormSubmission();

  // Deduplicate features by value (first occurrence wins) so the keyed {#each}
  // never receives duplicate keys and Svelte cannot throw each_key_duplicate.
  // A dev warning is emitted when duplicates are found so the data author can fix
  // their input, but the component continues to render the deduplicated list.
  const renderableFeatures = $derived.by(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    let hasDuplicates = false;
    for (const feature of features) {
      if (seen.has(feature)) {
        hasDuplicates = true;
      } else {
        seen.add(feature);
        result.push(feature);
      }
    }
    if (hasDuplicates) {
      devWarn(
        '[cinder/PricingCard] Duplicate feature values detected. Each feature must be unique when used as a list key. Duplicates were removed; only the first occurrence of each value is shown.',
      );
    }
    return result;
  });

  const priceParts = $derived(splitPrice(price, period));

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const level = $derived(
    Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3,
  );

  // The recommended tier's action is the strongest on the card, unless this is the visitor's own
  // plan: a "Current plan" action has nothing left to push, and the Selected flag, the accent
  // border and the tint already carry the state, so it never shouts like "Choose Pro".
  const ctaVariant = $derived(featured && !selected ? 'primary' : 'secondary');

  /**
   * Compose `rel` for the CTA anchor (mirrors grid-list-item.svelte).
   * When target matches "_blank" (case-insensitive), merge "noopener" and
   * "noreferrer" into whatever the consumer supplied, deduplicating tokens —
   * this closes the reverse-tabnabbing hole a bare target="_blank" leaves
   * open, without clobbering a consumer-provided rel.
   */
  const composedRel = $derived.by(() => {
    const isBlank = target?.toLowerCase() === '_blank';
    if (!isBlank) return rel;
    const tokens = new Set((rel ?? '').split(/\s+/).filter(Boolean));
    tokens.add('noopener');
    tokens.add('noreferrer');
    return [...tokens].join(' ');
  });
</script>

<svelte:window onpageshow={submission.onpageshow} />

<div
  class={classNames('cinder-pricing-card', className)}
  data-cinder-selected={selected ? '' : undefined}
  data-cinder-featured={featured ? '' : undefined}
  aria-current={selected ? 'true' : undefined}
  {...rest}
>
  <div class="cinder-pricing-card__header">
    <div class="cinder-pricing-card__heading-row">
      <svelte:element this={`h${level}`} class="cinder-pricing-card__name">{name}</svelte:element>
      <!-- A visible, non-color cue for the selected plan: the accent border and
           CTA tint alone would not be perceivable to a colour-blind sighted
           user (WCAG 1.4.1), so the selected state also carries explicit text. -->
      {#if featured}
        <Badge variant="accent" size="sm" class="cinder-pricing-card__featured-badge"
          >{featuredLabel}</Badge
        >
      {/if}
      {#if selected}
        <Badge
          variant="accent"
          appearance="outlined"
          size="sm"
          class="cinder-pricing-card__selected-flag">{selectedLabel}</Badge
        >
      {/if}
    </div>
    {#if description}
      <p class="cinder-pricing-card__description">{description}</p>
    {/if}
    <p class="cinder-pricing-card__price">
      {priceParts.amount}{#if priceParts.unit}<span
          class="cinder-pricing-card__period"
          data-cinder-separate={period || !/^\s/.test(priceParts.unit) ? '' : undefined}
          >{priceParts.unit}</span
        >{/if}
    </p>
  </div>

  <div class="cinder-pricing-card__body">
    <ul class="cinder-pricing-card__features">
      {#each renderableFeatures as feature (feature)}
        <li class="cinder-pricing-card__feature">
          <span class="cinder-pricing-card__mark" aria-hidden="true"><Check /></span>
          <span>{feature}</span>
        </li>
      {/each}
    </ul>

    {#if caveat}
      <p class="cinder-pricing-card__caveat" data-cinder-caveat="">
        {#if typeof caveat === 'string'}{caveat}{:else}{@render caveat()}{/if}
      </p>
    {/if}
  </div>

  <div class="cinder-pricing-card__footer">
    <!-- Only the inner CTA element swaps between an anchor, a button and a form — the
         outer card structure stays a fixed div (see steps.svelte for the same
         per-item action-swap pattern). onPlanSelect is not mutually exclusive
         with href: both may be passed, mirroring Button's own anchor branch,
         which is useful for firing analytics alongside navigation. -->
    {#if href !== undefined}
      <Button
        label={callToActionLabel}
        variant={ctaVariant}
        fullWidth
        {href}
        {target}
        rel={composedRel}
        onclick={onPlanSelect}
      />
    {:else if formAction !== undefined}
      <form method="post" action={formAction.action} onsubmit={submission.onsubmit()}>
        {#each Object.entries(formAction.fields ?? {}) as [fieldName, fieldValue] (fieldName)}
          <input type="hidden" name={fieldName} value={fieldValue} />
        {/each}
        <Button
          type="submit"
          label={callToActionLabel}
          variant={ctaVariant}
          fullWidth
          onclick={onPlanSelect}
          loading={submission.isPending()}
          {loadingStatus}
        />
      </form>
    {:else}
      <Button label={callToActionLabel} variant={ctaVariant} fullWidth onclick={onPlanSelect} />
    {/if}
  </div>
</div>
