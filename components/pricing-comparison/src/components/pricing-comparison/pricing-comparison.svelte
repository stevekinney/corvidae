<script lang="ts" module>
  export type {
    PricingComparisonCallToAction,
    PricingComparisonFeature,
    PricingComparisonGroup,
    PricingComparisonProps,
    PricingComparisonTier,
    PricingComparisonValue,
  } from './pricing-comparison.types.ts';
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import Minus from '@lucide/svelte/icons/minus';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import VisuallyHidden from '@lostgradient/visually-hidden/components/visually-hidden/visually-hidden.svelte';

  import type {
    PricingComparisonFeature,
    PricingComparisonGroup,
    PricingComparisonProps,
    PricingComparisonTier,
    PricingComparisonValue,
  } from './pricing-comparison.types.ts';
  import './pricing-comparison.css';

  let {
    caption,
    captionVisible = false,
    tiers,
    groups,
    headingLevel = 3,
    featuredLabel = 'Most popular',
    includedLabel = 'Included',
    notIncludedLabel = 'Not included',
    loadingStatus = 'Submitting…',
    featuresLabel = 'Features',
    class: customClassName,
    ...rest
  }: PricingComparisonProps = $props();

  const uid = $props.id();
  const submission = createFormSubmission();

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const tag = $derived(
    `h${Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3}`,
  );

  /** Keeps the first of each repeated id, since a keyed list throws on a repeated key. */
  function uniqueById<Item extends { id: string }>(items: unknown, noun: string): Item[] {
    const seen = new Set<string>();
    const result: Item[] = [];
    let hasDuplicates = false;
    for (const item of Array.isArray(items) ? (items as Item[]) : []) {
      if (seen.has(item.id)) {
        hasDuplicates = true;
      } else {
        seen.add(item.id);
        result.push(item);
      }
    }
    if (hasDuplicates) {
      devWarn(
        `[cinder/PricingComparison] Duplicate ${noun} ids detected. Each id must be unique. Duplicates were removed; only the first with each id is shown.`,
      );
    }
    return result;
  }

  // Only the first featured tier stays featured.
  const renderableTiers = $derived.by(() => {
    const unique = uniqueById<PricingComparisonTier>(tiers, 'tier');
    const featuredCount = unique.filter((tier) => tier.featured).length;
    if (featuredCount > 1) {
      devWarn(
        '[cinder/PricingComparison] More than one tier is featured. Only the first featured tier is marked.',
      );
    }
    let seenFeatured = false;
    return unique.map((tier) => {
      const featured = tier.featured === true && !seenFeatured;
      if (featured) seenFeatured = true;
      return { ...tier, featured };
    });
  });

  // A group with no features has nothing to compare, so it is dropped.
  const renderableGroups = $derived(
    uniqueById<PricingComparisonGroup>(groups, 'group')
      .map((group) => ({
        ...group,
        features: uniqueById<PricingComparisonFeature>(group.features, 'feature'),
      }))
      .filter((group) => group.features.length > 0),
  );

  /** What a tier gives for a feature; a tier the feature does not name does not include it. */
  function valueFor(feature: PricingComparisonFeature, tierId: string): PricingComparisonValue {
    const values = feature.values ?? {};
    return Object.hasOwn(values, tierId) ? values[tierId]! : false;
  }

  /** Whether a value counts as included: `true`, or text that is not empty. */
  function isIncluded(value: PricingComparisonValue): boolean {
    return value === true || (typeof value === 'string' && value !== '');
  }

  /**
   * Every group with every feature in it, included or not, so the plans stay comparable in the
   * stacked layout: a reader sees what a plan lacks without opening another card.
   */
  function stackedGroups(tierId: string) {
    return renderableGroups.map((group) => ({
      id: group.id,
      label: group.label,
      features: group.features.map((feature) => ({ feature, value: valueFor(feature, tierId) })),
    }));
  }

  // The table header has a row for each part of a plan, so a part that wraps in one plan moves that
  // row and those below it in every plan alike. A part no plan has gets no row.
  const hasDescription = $derived(renderableTiers.some((tier) => tier.description));
  const hasAction = $derived(renderableTiers.some((tier) => tier.callToAction !== undefined));
  const headerRows = $derived(2 + Number(Boolean(hasDescription)) + Number(hasAction));
</script>

{#snippet featuredBadge(tier: PricingComparisonTier)}
  {#if tier.featured}
    <Badge variant="accent" size="sm" class="cinder-pricing-comparison__featured-badge"
      >{featuredLabel}</Badge
    >
  {/if}
{/snippet}

{#snippet tierPrice(tier: PricingComparisonTier)}
  <span class="cinder-pricing-comparison__price"
    >{tier.price}{#if tier.period}<span class="cinder-pricing-comparison__period"
        >{tier.period}</span
      >{/if}</span
  >
{/snippet}

{#snippet tierAction(tier: PricingComparisonTier)}
  {#if tier.callToAction?.formAction !== undefined}
    {const formAction = $derived(tier.callToAction.formAction)}
    <form
      class="cinder-pricing-comparison__form"
      method="post"
      action={formAction.action}
      onsubmit={submission.onsubmit(tier.id)}
    >
      {#each Object.entries(formAction.fields ?? {}) as [name, value] (name)}
        <input type="hidden" {name} {value} />
      {/each}
      <Button
        type="submit"
        label={tier.callToAction.label}
        variant={tier.featured ? 'primary' : 'secondary'}
        size="md"
        loading={submission.isPending(tier.id)}
        aria-disabled={submission.isBlocked(tier.id) ? 'true' : undefined}
        {loadingStatus}
      />
    </form>
  {:else if tier.callToAction}
    <Button
      label={tier.callToAction.label}
      href={tier.callToAction.href}
      variant={tier.featured ? 'primary' : 'secondary'}
      size="md"
    />
  {/if}
{/snippet}

<svelte:window onpageshow={submission.onpageshow} />

{#if renderableTiers.length > 0}
  <div
    {...rest}
    class={classNames('cinder-pricing-comparison', customClassName)}
    style:--_cinder-pricing-comparison-plans={renderableTiers.length}
  >
    <table class="cinder-pricing-comparison__table">
      <caption
        class="cinder-pricing-comparison__caption"
        data-cinder-visible={captionVisible ? '' : undefined}>{caption}</caption
      >
      <thead>
        <tr>
          <td class="cinder-pricing-comparison__corner" rowspan={headerRows}
            ><VisuallyHidden>{featuresLabel}</VisuallyHidden></td
          >
          {#each renderableTiers as tier (tier.id)}
            <th scope="col" data-cinder-featured={tier.featured ? '' : undefined}>
              <div class="cinder-pricing-comparison__header">
                {@render featuredBadge(tier)}
                <span class="cinder-pricing-comparison__name">{tier.name}</span>
              </div>
            </th>
          {/each}
        </tr>
        <tr>
          {#each renderableTiers as tier (tier.id)}
            <th scope="col" data-cinder-featured={tier.featured ? '' : undefined}>
              <div class="cinder-pricing-comparison__header">{@render tierPrice(tier)}</div>
            </th>
          {/each}
        </tr>
        {#if hasDescription}
          <tr>
            {#each renderableTiers as tier (tier.id)}
              <td data-cinder-featured={tier.featured ? '' : undefined}>
                {#if tier.description}
                  <div class="cinder-pricing-comparison__header">
                    <span class="cinder-pricing-comparison__tier-description"
                      >{tier.description}</span
                    >
                  </div>
                {/if}
              </td>
            {/each}
          </tr>
        {/if}
        {#if hasAction}
          <tr>
            {#each renderableTiers as tier (tier.id)}
              <td data-cinder-featured={tier.featured ? '' : undefined}>
                <div class="cinder-pricing-comparison__header">{@render tierAction(tier)}</div>
              </td>
            {/each}
          </tr>
        {/if}
      </thead>
      {#each renderableGroups as group (group.id)}
        <tbody>
          <tr class="cinder-pricing-comparison__group-row">
            <th scope="colgroup" colspan={renderableTiers.length + 1}>{group.label}</th>
          </tr>
          {#each group.features as feature (feature.id)}
            <tr>
              <th scope="row">
                <span class="cinder-pricing-comparison__label">{feature.label}</span>
                {#if feature.description}
                  <span class="cinder-pricing-comparison__feature-description"
                    >{feature.description}</span
                  >
                {/if}
              </th>
              {#each renderableTiers as tier (tier.id)}
                {const value = $derived(valueFor(feature, tier.id))}
                <td data-cinder-featured={tier.featured ? '' : undefined}>
                  {#if typeof value === 'string' && value !== ''}
                    {value}
                  {:else if value === true}
                    <span aria-hidden="true" class="cinder-pricing-comparison__mark"><Check /></span
                    ><VisuallyHidden>{includedLabel}</VisuallyHidden>
                  {:else}
                    <span
                      aria-hidden="true"
                      class="cinder-pricing-comparison__mark"
                      data-cinder-excluded=""><Minus /></span
                    ><VisuallyHidden>{notIncludedLabel}</VisuallyHidden>
                  {/if}
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      {/each}
    </table>

    <div class="cinder-pricing-comparison__stacked" role="group" aria-label={caption}>
      {#each renderableTiers as tier (tier.id)}
        {const headingId = $derived(`${uid}-${tier.id}`)}
        <section
          class="cinder-pricing-comparison__tier"
          data-cinder-featured={tier.featured ? '' : undefined}
          aria-labelledby={headingId}
        >
          <div class="cinder-pricing-comparison__tier-header">
            {@render featuredBadge(tier)}
            <svelte:element this={tag} id={headingId} class="cinder-pricing-comparison__name"
              >{tier.name}</svelte:element
            >
            {@render tierPrice(tier)}
            {#if tier.description}
              <p class="cinder-pricing-comparison__tier-description">{tier.description}</p>
            {/if}
            {@render tierAction(tier)}
          </div>
          {#each stackedGroups(tier.id) as group (group.id)}
            {const groupId = $derived(`${headingId}-${group.id}`)}
            <div role="group" aria-labelledby={groupId} class="cinder-pricing-comparison__group">
              <p id={groupId} class="cinder-pricing-comparison__group-label">{group.label}</p>
              <ul class="cinder-pricing-comparison__included">
                {#each group.features as { feature, value } (feature.id)}
                  <li>
                    {#if isIncluded(value) && typeof value === 'string'}
                      <span
                        >{feature.label}:
                        <span class="cinder-pricing-comparison__value">{value}</span></span
                      >
                    {:else if value === true}
                      <span aria-hidden="true" class="cinder-pricing-comparison__mark"
                        ><Check /></span
                      ><span>{feature.label}<VisuallyHidden>: {includedLabel}</VisuallyHidden></span
                      >
                    {:else}
                      <span
                        aria-hidden="true"
                        class="cinder-pricing-comparison__mark"
                        data-cinder-excluded=""><Minus /></span
                      ><span class="cinder-pricing-comparison__not-included"
                        >{feature.label}<VisuallyHidden>: {notIncludedLabel}</VisuallyHidden></span
                      >
                    {/if}
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </section>
      {/each}
    </div>
  </div>
{/if}
