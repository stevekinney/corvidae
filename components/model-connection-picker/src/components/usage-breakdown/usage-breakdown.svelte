<script lang="ts">
  import { DescriptionList, Meter, Text, type DescriptionListItem } from '@lostgradient/cinder';

  import { plainText } from '../../utilities/display-values.ts';
  import type { UsageBreakdownProps } from './usage-breakdown.types.ts';
  import {
    budgetEntries,
    costItems,
    defaultUsageBreakdownCopy,
    detailItems,
    quotaEntries,
    tokenItems,
    type UsageLimitEntry,
  } from './usage-breakdown.utilities.ts';

  let {
    label,
    usage,
    status,
    headingLevel = 3,
    copy: copyOverrides,
  }: UsageBreakdownProps = $props();

  const copy = $derived({ ...defaultUsageBreakdownCopy, ...copyOverrides });
  // A host that writes `null` for what it leaves out means the same thing.
  const record = $derived(typeof usage === 'object' && usage !== null ? usage : undefined);
  const partial = $derived(
    typeof record?.partial === 'object' && record.partial !== null ? record.partial : undefined,
  );
  const shownStatus = $derived(status ?? (record === undefined ? 'empty' : undefined));
  const heading = $derived(`h${headingLevel}` as const);
  const entryHeading = $derived(`h${headingLevel + 1}` as 'h3' | 'h4' | 'h5' | 'h6');

  const quota = $derived(record === undefined ? [] : quotaEntries(record, copy));
  // A plan has an allowance whether or not anyone knows it, so unknown is said.
  const planAllowanceUnknown = $derived(record?.billing === 'plan' && quota.length === 0);
  const budget = $derived(record === undefined ? [] : budgetEntries(record, copy));
  const tokens = $derived(record === undefined ? [] : tokenItems(record, copy));
  const cost = $derived(record === undefined ? [] : costItems(record, copy));
</script>

{#snippet title(text: string)}
  <Text as={heading} variant="h5">{text}</Text>
{/snippet}

{#snippet facts(id: string, text: string, items: DescriptionListItem[])}
  {#if items.length > 0}
    <div class="usage-breakdown__section" data-usage-section={id}>
      {@render title(text)}
      <DescriptionList variant="two-column" {items} />
    </div>
  {/if}
{/snippet}

{#snippet limits(id: string, text: string, entries: UsageLimitEntry[])}
  {#if entries.length > 0}
    <div class="usage-breakdown__section" data-usage-section={id}>
      {@render title(text)}
      {#each entries as entry, index (index)}
        <div class="usage-breakdown__section">
          <Text as={entryHeading} variant="body"><bdi>{entry.label}</bdi></Text>
          <DescriptionList variant="two-column" items={entry.items} />
          {#if entry.bar !== undefined}
            <Meter
              value={entry.bar.percent}
              ariaLabel={[text, plainText(entry.label)].filter(Boolean).join(', ')}
              ariaValueText={entry.bar.text}
            />
          {/if}
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

<section class="usage-breakdown" aria-label={plainText(label)}>
  {#if shownStatus !== undefined}
    <Text><span data-usage-status={shownStatus}>{copy.statusLabel(shownStatus)}</span></Text>
  {/if}
  {#if record !== undefined}
    {#if partial !== undefined}
      {@const covered = plainText(partial.covered)}
      <Text>
        <span data-usage-partial>
          {#if covered === ''}
            {copy.partial}
          {:else}
            {copy.partialCovers} <bdi>{covered}</bdi>.
          {/if}
          {copy.partialMissing}
        </span>
      </Text>
    {/if}
    {#if record.corrected === true}
      <Text>{copy.corrected}</Text>
    {/if}
    {@render facts('details', copy.detailsHeading, detailItems(record, copy))}
    {@render facts('tokens', copy.tokensHeading, tokens)}
    {@render facts('cost', copy.costHeading, cost)}
    {#if planAllowanceUnknown}
      {@render facts('quota', copy.quotaHeading, [
        { id: 'remaining', term: copy.remaining, definition: copy.unknown },
      ])}
    {:else}
      {@render limits('quota', copy.quotaHeading, quota)}
    {/if}
    {@render limits('budget', copy.budgetHeading, budget)}
  {/if}
</section>
