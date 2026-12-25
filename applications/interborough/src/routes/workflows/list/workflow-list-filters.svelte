<script lang="ts">
  /**
   * Workflow list filter bar (plan §9.2 T2.1, design `Weft UI.dc.html`
   * "Workflow list" filter row). `FilterBar` (Cinder) is the shell;
   * status is a multi-select toggle row above it (a `select` facet only
   * carries one value, but `ListFilter.status` accepts several — plan
   * §10.3-adjacent, matches the design's row of independently pressable
   * status pills) and "Search attributes" is a disclosure toggle for
   * `query-builder.svelte` below it (plan §10.3).
   *
   * `FilterBar`'s `custom` facet snippet gets no wrapping label from
   * the bar itself (verified against `filter-bar.svelte`: the
   * `custom` branch renders the snippet in a bare `<div>`, no `aria-label`)
   * — every custom control below supplies its own accessible name.
   *
   * Tags and status are NOT modeled as `FilterBar` "applied filter"
   * chips: `AppliedFilter` is one value per facet key, but both are
   * multi-valued and already self-represent their active state (`TagInput`
   * renders its own removable chips; the status row's pressed `Chip`s ARE
   * the active-state display) — routing them through the bar's single-chip
   * model would just duplicate that.
   */
  import {
    Chip,
    FilterBar,
    Input,
    Select,
    TagInput,
    type AppliedFilter,
  } from '@lostgradient/cinder';
  import { SlidersHorizontal } from '@lucide/svelte';
  import type { WorkflowStatus } from '@lostgradient/weft';
  import type { Snippet } from 'svelte';

  import type { WorkflowListQuery } from '~/src/lib/filters.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { workflowStatusBadge, WORKFLOW_STATUS_ORDER } from './workflow-status-badge.ts';
  import WorkflowStatusIcon from './workflow-status-icon.svelte';
  import {
    CREATED_DATE_PRESET_LABEL,
    createdDatePresetToTimeRange,
    denormalizeWorkflowStatusFilter,
    normalizeWorkflowStatusFilter,
    phoneStatusSegments,
    phoneStatusSelection,
    phoneStatusValue,
    timeRangeToCreatedDatePreset,
    toggleWorkflowStatus,
    type CreatedDatePreset,
  } from './workflow-list-filters.ts';

  interface WorkflowListFiltersProps {
    filter: WorkflowListQuery;
    onFilterChange: (next: WorkflowListQuery) => void;
    /** Opens the search-attribute query builder disclosure (plan §10.3). */
    queryBuilderOpen: boolean;
    onQueryBuilderOpenChange: (open: boolean) => void;
    /** How many attribute conditions are currently applied, shown on the disclosure toggle. */
    activeConditionCount: number;
    /** The address names the type, so the list offers no filter for it. */
    lockType?: boolean;
    /**
     * The live switch, for the phone's Filter sheet. The sheet's row names it, so it is drawn with
     * its own label hidden. On a wide screen the list's header holds it.
     */
    liveSwitch?: Snippet;
    /** Whether live updates are on, which the phone's Live updates row says as On or Off. */
    liveUpdatesOn?: boolean;
  }

  let {
    filter,
    onFilterChange,
    queryBuilderOpen,
    onQueryBuilderOpenChange,
    activeConditionCount,
    lockType = false,
    liveSwitch,
    liveUpdatesOn = false,
  }: WorkflowListFiltersProps = $props();

  const statuses = $derived(normalizeWorkflowStatusFilter(filter.status));
  const createdPreset = $derived(timeRangeToCreatedDatePreset(filter.createdAt));
  // No control sets the updated window: a link does (the Health overview's Failed in 24h), so the
  // chip names it, and removing it drops it.
  const updatedPreset = $derived(timeRangeToCreatedDatePreset(filter.updatedAt));

  /**
   * Builds the next filter via a mutator over a draft copy, using `delete`
   * (never `key: undefined`) to clear a field — `WorkflowListQuery`'s
   * optional fields have no `| undefined` in their VALUE type
   * (`exactOptionalPropertyTypes`), so the key must be omitted entirely to
   * mean "no filter on this dimension," matching `src/lib/client.ts`'s own
   * documented convention for the same compiler setting.
   */
  function patch(mutate: (draft: WorkflowListQuery) => void): void {
    const draft: WorkflowListQuery = { ...filter };
    mutate(draft);
    onFilterChange(draft);
  }

  function toggleStatus(status: WorkflowStatus): void {
    const next = denormalizeWorkflowStatusFilter(toggleWorkflowStatus(statuses, status));
    patch((draft) => {
      if (next === undefined) delete draft.status;
      else draft.status = next;
    });
  }

  // On a phone the first screen shows runs: the status is one select, and everything else sits
  // behind the Filter button and its sheet, which holds the search, the type, tags, date, the
  // attribute search and the live switch.
  const phone = $derived(phoneViewport.current);

  // In the row the select has no label beside it, so each option names what it filters ("Created
  // any time"); the phone sheet labels the field "Created" itself.
  const createdOptions = $derived(
    (['all', '24h', '7d', '30d'] as const satisfies readonly CreatedDatePreset[]).map((value) => ({
      value,
      label: phone
        ? CREATED_DATE_PRESET_LABEL[value]
        : value === 'all'
          ? 'Created any time'
          : `Created ${CREATED_DATE_PRESET_LABEL[value].toLowerCase()}`,
    })),
  );
  const conditionLabel = $derived(
    `${String(activeConditionCount)} ${activeConditionCount === 1 ? 'condition' : 'conditions'}`,
  );

  const appliedFilters = $derived(
    [
      filter.idPrefix && !phone
        ? { key: 'idPrefix', value: filter.idPrefix, label: 'ID prefix' }
        : null,
      phone && filter.tags && filter.tags.length > 0
        ? { key: 'tags', value: filter.tags.join(', '), label: 'Tags' }
        : null,
      // While the builder is open it shows the conditions themselves, so Filter only counts them.
      phone && activeConditionCount > 0
        ? {
            key: 'attributes',
            value: conditionLabel,
            label: 'Search attributes',
            count: activeConditionCount,
            chipVisible: !queryBuilderOpen,
          }
        : null,
      filter.type && !lockType ? { key: 'type', value: filter.type, label: 'Type' } : null,
      createdPreset !== 'all' ? { key: 'created', value: createdPreset, label: 'Created' } : null,
      filter.updatedAt !== undefined
        ? {
            key: 'updated',
            value:
              updatedPreset === 'all' ? 'Custom range' : CREATED_DATE_PRESET_LABEL[updatedPreset],
            label: 'Updated',
          }
        : null,
    ].filter((entry): entry is AppliedFilter => entry !== null),
  );

  function onSearchChange(value: string): void {
    patch((draft) => {
      if (value) draft.idPrefix = value;
      else delete draft.idPrefix;
    });
  }

  function onFacetChange(key: string, value: string): void {
    if (key === 'type') {
      patch((draft) => {
        if (value) draft.type = value;
        else delete draft.type;
      });
    } else if (key === 'created') {
      const range = createdDatePresetToTimeRange(value as CreatedDatePreset);
      patch((draft) => {
        if (range) draft.createdAt = range;
        else delete draft.createdAt;
      });
    }
  }

  function onTagsChange(tags: string[]): void {
    patch((draft) => {
      if (tags.length > 0) draft.tags = tags;
      else delete draft.tags;
    });
  }

  function onFilterRemove(key: string): void {
    patch((draft) => {
      if (key === 'idPrefix') delete draft.idPrefix;
      else if (key === 'tags') delete draft.tags;
      else if (key === 'attributes') {
        delete draft.attributes;
        delete draft.failedStep;
        delete draft.retrying;
      } else if (key === 'type') delete draft.type;
      else if (key === 'created') delete draft.createdAt;
      else if (key === 'updated') delete draft.updatedAt;
    });
  }
</script>

<div class="weft-workflow-filters">
  <div class="weft-workflow-filters__layout">
    {#if phone}
      <FilterBar
        class="weft-workflow-filters__bar"
        aria-label="Workflow filters"
        layout="narrow"
        segments={phoneStatusSegments(statuses)}
        segmentValue={phoneStatusValue(statuses)}
        segmentsLabel="Status"
        searchQuery={filter.idPrefix ?? ''}
        searchPlaceholder="Search by workflow ID"
        searchAriaLabel="Filter by workflow ID prefix"
        onSegmentChange={(value) => {
          const next = denormalizeWorkflowStatusFilter(phoneStatusSelection(value, statuses));
          patch((draft) => {
            if (next === undefined) delete draft.status;
            else draft.status = next;
          });
        }}
        {onSearchChange}
        {appliedFilters}
        {onFacetChange}
        {onFilterRemove}
        facets={[
          ...(lockType
            ? []
            : [{ type: 'custom' as const, key: 'type', label: 'Type', control: typeControl }]),
          { type: 'custom', key: 'tags', label: 'Tags', control: tagsControl },
          { type: 'custom', key: 'created', label: 'Created', control: createdControl },
          {
            type: 'custom',
            key: 'attributes',
            label: 'Search attributes',
            control: attributesControl,
          },
          ...(liveSwitch === undefined
            ? []
            : [
                {
                  type: 'custom' as const,
                  key: 'live',
                  label: 'Live updates',
                  summary: liveUpdatesOn ? 'On' : 'Off',
                  control: liveControl,
                },
              ]),
        ]}
      />
    {:else}
      <div class="weft-workflow-filters__status-row" role="group" aria-label="Filter by status">
        <span class="weft-workflow-filters__label" aria-hidden="true">Status</span>
        {#each WORKFLOW_STATUS_ORDER as status (status)}
          {@const badge = workflowStatusBadge(status)}
          {@const pressed = statuses.includes(status)}
          <Chip
            mode="toggle"
            label={badge.label}
            variant={pressed ? badge.tone : 'neutral'}
            density="toolbar"
            {pressed}
            onPressedChange={() => toggleStatus(status)}
            {...pressed ? {} : { leadingIcon: statusIcon }}
          />
          <!-- Only while it is not pressed: the check a pressed chip draws takes the icon's place,
               so choosing a status never moves the ones after it. -->
          {#snippet statusIcon()}<WorkflowStatusIcon icon={badge.icon} chip />{/snippet}
        {/each}
      </div>
    {/if}

    {#if !phone}
      <div class="weft-workflow-filters__row">
        <FilterBar
          class="weft-workflow-filters__bar"
          aria-label="Workflow filters"
          searchQuery={filter.idPrefix ?? ''}
          searchPlaceholder="Search by workflow ID"
          searchAriaLabel="Filter by workflow ID prefix"
          {onSearchChange}
          {appliedFilters}
          {onFacetChange}
          {onFilterRemove}
          facets={[
            ...(lockType
              ? []
              : [{ type: 'custom' as const, key: 'type', label: 'Type', control: typeControl }]),
            { type: 'custom', key: 'tags', label: 'Tags', control: tagsControl },
            { type: 'custom', key: 'created', label: 'Created', control: createdControl },
          ]}
        />

        <div class="weft-workflow-filters__actions">
          <button
            type="button"
            class="weft-workflow-filters__query-builder-toggle"
            aria-expanded={queryBuilderOpen}
            onclick={() => onQueryBuilderOpenChange(!queryBuilderOpen)}
          >
            <SlidersHorizontal aria-hidden="true" size={13} />
            Search attributes
            {#if activeConditionCount > 0}<span class="weft-workflow-filters__condition-count"
                >{activeConditionCount}</span
              >{/if}
          </button>
        </div>
      </div>
    {/if}
  </div>
</div>

{#snippet attributesControl()}
  <button
    type="button"
    class="weft-workflow-filters__query-builder-toggle"
    aria-expanded={queryBuilderOpen}
    onclick={() => onQueryBuilderOpenChange(!queryBuilderOpen)}
  >
    <SlidersHorizontal aria-hidden="true" size={13} />
    {queryBuilderOpen ? 'Hide the attribute search' : 'Show the attribute search'}
  </button>
{/snippet}

{#snippet liveControl()}
  <!-- hidden-label-allowed: the Filter sheet's Live updates row names this switch above it -->
  <div class="weft-workflow-filters__actions">{@render liveSwitch?.()}</div>
{/snippet}

{#snippet typeControl({ onValueChange }: { value: string; onValueChange: (value: string) => void })}
  <Input
    id="weft-workflow-filter-type"
    label="Workflow type"
    labelVisible={false}
    placeholder="Workflow type"
    value={filter.type ?? ''}
    oninput={(event) => onValueChange((event.currentTarget as HTMLInputElement).value)}
  />
{/snippet}

{#snippet tagsControl()}
  <TagInput
    id="weft-workflow-filter-tags"
    aria-label="Filter by tags (matches all)"
    placeholder="Filter by tag"
    value={filter.tags ?? []}
    onValueChange={onTagsChange}
  />
{/snippet}

{#snippet createdControl({
  onValueChange,
}: {
  value: string;
  onValueChange: (value: string) => void;
})}
  <Select
    id="weft-workflow-filter-created"
    aria-label="Filter by created date"
    options={createdOptions}
    value={createdPreset}
    onchange={(event) => onValueChange((event.currentTarget as HTMLSelectElement).value)}
  />
{/snippet}
