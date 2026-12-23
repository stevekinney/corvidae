<script lang="ts">
  import { DescriptionList, Meter, StatusDot, Text } from '@lostgradient/cinder';
  import type { DescriptionListItem } from '@lostgradient/cinder';

  import { plainText } from '../../utilities/display-values.ts';
  import type { UsageBreakdownProps } from './usage-breakdown.types.ts';
  import {
    defaultUsageBreakdownCopy,
    headingTags,
    isCorrected,
    partialOf,
    shownRecord,
    shownTimeZone,
    statusLine,
    usageView,
    type UsageLimitEntry,
  } from './usage-breakdown.utilities.ts';
  import './usage-breakdown.css';

  let {
    label,
    usage,
    status,
    headingLevel = 3,
    timeZone,
    copy: copyOverrides,
  }: UsageBreakdownProps = $props();

  const noteId = $props.id();
  let mounted = $state(false);
  $effect(() => {
    mounted = true;
  });

  const copy = $derived({ ...defaultUsageBreakdownCopy, ...copyOverrides });
  const record = $derived(shownRecord(status, usage));
  const line = $derived(statusLine(status, record, copy));
  const headings = $derived(headingTags(headingLevel));
  const view = $derived(
    record === undefined ? undefined : usageView(record, copy, shownTimeZone(timeZone, mounted)),
  );
  const partial = $derived(record === undefined ? undefined : partialOf(record));
  // A plan has an allowance whether or not anyone knows it, so unknown is said.
  const planAllowanceUnknown = $derived(record?.billing === 'plan' && view?.quotas.length === 0);
</script>

{#snippet title(text: string)}
  <Text as={headings.section} variant="h5">{text}</Text>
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
      <div class="usage-breakdown__entries">
        {#each entries as entry, index (index)}
          <div class="usage-breakdown__entry" data-usage-entry>
            {#if entry.label !== undefined}
              <Text as={headings.entry} variant="body" class="usage-breakdown__label"
                ><bdi>{entry.label}</bdi></Text
              >
            {/if}
            {#if entry.reached !== undefined}
              <span data-usage-reached>
                <StatusDot status={entry.reachedTone} label={entry.reached} labelVisible />
              </span>
            {/if}
            {#if entry.bar !== undefined}
              <Text><span data-usage-caption>{entry.bar.caption}</span></Text>
              <Meter
                value={entry.bar.percent}
                ariaLabel={entry.meterName}
                ariaValueText={entry.bar.caption}
                aria-describedby={view?.reported === true ? noteId : undefined}
              />
            {/if}
            {#if entry.items.length > 0}
              <DescriptionList variant="two-column" items={entry.items} />
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

<section class="usage-breakdown" aria-label={plainText(label)}>
  <!-- An empty wrapper would still take the gap above the first section. -->
  {#if line !== undefined || partial !== undefined || (record !== undefined && isCorrected(record)) || view?.reported === true}
    <div class="usage-breakdown__notes">
      {#if line !== undefined}
        <div class="usage-breakdown__status" data-usage-status={line.kind}>
          {#if line.tone === undefined}
            <Text>{line.label}</Text>
          {:else}
            <StatusDot status={line.tone} label={line.label} labelVisible />
          {/if}
        </div>
      {/if}
      {#if partial !== undefined}
        <Text>
          <span data-usage-partial>
            {#if partial.covered === ''}
              {copy.partial}
            {:else}
              {copy.partialCovers} <bdi>{partial.covered}</bdi>.
            {/if}
            {copy.partialMissing}
          </span>
        </Text>
      {/if}
      {#if record !== undefined && isCorrected(record)}
        <Text>{copy.corrected}</Text>
      {/if}
      {#if view?.reported === true}
        <Text><span id={noteId} class="usage-breakdown__note">{copy.figuresNote}</span></Text>
      {/if}
    </div>
  {/if}
  {#if view !== undefined}
    <div class="usage-breakdown__section" data-usage-section="details">
      <DescriptionList variant="two-column" items={view.details} />
    </div>
    {#if view.tokens.length > 0}
      <div class="usage-breakdown__section" data-usage-section="tokens">
        {@render title(copy.tokensHeading)}
        <div>
          {#each view.tokens as group, index (index)}
            <DescriptionList
              variant="two-column"
              items={group.items}
              class={group.part ? 'usage-breakdown__part' : ''}
            />
          {/each}
        </div>
      </div>
    {/if}
    {@render facts('cost', copy.costHeading, view.cost)}
    {#if planAllowanceUnknown}
      {@render facts('quotas', copy.quotaHeading, [
        { id: 'remaining', term: copy.remaining, definition: copy.unknown },
      ])}
    {:else}
      {@render limits('quotas', copy.quotaHeading, view.quotas)}
    {/if}
    {@render limits('budgets', copy.budgetHeading, view.budgets)}
  {/if}
</section>
