<script lang="ts" module>
  export type {
    JobListingGroupBy,
    JobListingHeadingLevel,
    JobListingItem,
    JobListingProps,
  } from './job-listing.types.ts';
</script>

<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Clock from '@lucide/svelte/icons/clock';
  import MapPin from '@lucide/svelte/icons/map-pin';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';

  import type { JobListingItem, JobListingProps } from './job-listing.types.ts';
  import './job-listing.css';

  let {
    items,
    groupBy = 'none',
    headingLevel = 3,
    header,
    emptyMessage = 'No open positions right now.',
    class: customClassName,
    ...rest
  }: JobListingProps = $props();

  const uid = $props.id();

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const baseLevel = $derived(
    Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3,
  );
  const grouped = $derived(groupBy === 'department');
  const departmentTag = $derived(`h${baseLevel}`);
  const titleTag = $derived(`h${grouped ? Math.min(baseLevel + 1, 6) : baseLevel}`);

  // Keyed lists throw on a repeated key, so a repeated id keeps only its first position.
  const renderableItems = $derived.by(() => {
    const seen = new Set<string>();
    const result: JobListingItem[] = [];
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
        '[cinder/JobListing] Duplicate item ids detected. Each id must be unique. Duplicates were removed; only the first item with each id is shown.',
      );
    }
    return result;
  });

  // Departments in the order they first appear; positions with none end in "Other".
  const groups = $derived.by(() => {
    const byDepartment = new Map<string, JobListingItem[]>();
    const other: JobListingItem[] = [];
    for (const item of renderableItems) {
      if (item.department) {
        const group = byDepartment.get(item.department);
        if (group) group.push(item);
        else byDepartment.set(item.department, [item]);
      } else {
        other.push(item);
      }
    }
    const result = [...byDepartment].map(([department, groupItems]) => ({
      department,
      items: groupItems,
    }));
    if (other.length > 0) result.push({ department: 'Other', items: other });
    return result;
  });
</script>

{#snippet job(item: JobListingItem)}
  <li class="cinder-job-listing__item">
    <div class="cinder-job-listing__header">
      <svelte:element this={titleTag} class="cinder-job-listing__title">
        <a class="cinder-job-listing__link" href={item.href}>{item.title}</a>
      </svelte:element>
      {#if !grouped && item.department}
        <Badge variant="neutral" size="sm">{item.department}</Badge>
      {/if}
      <ChevronRight class="cinder-job-listing__chevron" size={20} aria-hidden="true" />
    </div>
    {#if item.description}
      <p class="cinder-job-listing__description">{item.description}</p>
    {/if}
    {#if item.location || item.employmentType}
      <ul class="cinder-job-listing__meta">
        {#if item.location}
          <li>
            <MapPin size={16} aria-hidden="true" />
            {item.location}
          </li>
        {/if}
        {#if item.employmentType}
          <li>
            <Clock size={16} aria-hidden="true" />
            {item.employmentType}
          </li>
        {/if}
      </ul>
    {/if}
  </li>
{/snippet}

<div
  {...rest}
  class={classNames('cinder-job-listing', customClassName)}
  data-cinder-grouped={grouped ? '' : undefined}
>
  {#if header}
    <div class="cinder-job-listing__intro">{@render header()}</div>
  {/if}
  {#if renderableItems.length === 0}
    <p class="cinder-job-listing__empty">{emptyMessage}</p>
  {:else if grouped}
    {#each groups as group, index (index)}
      <section class="cinder-job-listing__group" aria-labelledby="{uid}-department-{index}">
        <svelte:element
          this={departmentTag}
          class="cinder-job-listing__department"
          id="{uid}-department-{index}">{group.department}</svelte:element
        >
        <ul class="cinder-job-listing__list">
          {#each group.items as item (item.id)}
            {@render job(item)}
          {/each}
        </ul>
      </section>
    {/each}
  {:else}
    <ul class="cinder-job-listing__list">
      {#each renderableItems as item (item.id)}
        {@render job(item)}
      {/each}
    </ul>
  {/if}
</div>
