<script lang="ts">
  /**
   * The Models part of Settings › Models (board SettingsShell, "Models, /settings/models" and
   * "Models, provider connected"): every model the connected providers offer, as a table of
   * Model, Abilities, Context and Allowed. It only reads. Which models agents may use is set under
   * Allowed models, so the Allowed column says what that policy permits (a green dot and the word)
   * and the table has no switch, no edit and no Save.
   *
   * It is an operator table (board ListPatterns, "Option A, for operator tables only"): dense,
   * sortable by model and context, the identifier small and monospaced under the name. With no
   * provider connected it is an empty state that points up to Providers. When the list of models
   * fails to load after the key was saved, the error sits here and the provider row stays Connected.
   */
  import {
    EmptyState,
    ErrorState,
    FormSection,
    Pagination,
    SearchField,
    StatusDot,
    Table,
    Text,
    type TableSort,
  } from '@lostgradient/cinder';
  import { Cpu } from '@lucide/svelte';

  import { MODELS_COPY } from '~/src/application/copy/models.ts';
  import type { ProviderModel } from '~/src/lib/host-providers.ts';
  import { deniedProvidersOf, isModelAllowed, type ModelPolicy } from '../model-policy-edit.ts';
  import { formatContext, formatModelAbilities, modelDisplayName } from './format-model.ts';

  /** Why the list of models did not come back: the names of the providers that are connected, and the answer's status. */
  export interface CatalogFailure {
    readonly providers: readonly string[];
    readonly status: number | undefined;
  }

  interface Props {
    /** The models the connected providers offer. */
    models: readonly ProviderModel[];
    /** The model policy, which says which of them agents may use. */
    policy: ModelPolicy;
    /** Set when the list of models failed to load; the table is not drawn then. */
    failure?: CatalogFailure | undefined;
    /** Reads the list of models again. */
    onRetry: () => void;
    /** Takes the person to the Providers section, for the empty list. */
    onGoToProviders: () => void;
  }

  let { models, policy, failure, onRetry, onGoToProviders }: Props = $props();

  const copy = MODELS_COPY.models;
  const PROVIDERS_ANCHOR = '#ib-models-providers';

  /** How many models a page of the table holds; a longer list is paged, since OpenRouter lists hundreds. */
  const PAGE_SIZE = 25;

  let sort = $state<TableSort | undefined>(undefined);
  let filter = $state('');
  let page = $state(1);

  const denied = $derived(deniedProvidersOf(policy));
  const sorted = $derived.by(() => {
    const listed = models.map((model) => ({
      model,
      name: modelDisplayName(model.model),
      allowed:
        !model.off && !denied.includes(model.provider) && isModelAllowed(policy, model.model),
    }));
    if (sort === undefined) return listed;
    const direction = sort.direction === 'ascending' ? 1 : -1;
    return listed.toSorted((a, b) =>
      sort?.column === 'context'
        ? direction * (a.model.contextWindowTokens - b.model.contextWindowTokens)
        : direction * a.name.localeCompare(b.name, 'en', { numeric: true }),
    );
  });

  /** Whether the list is long enough to page, and so to filter: the filter field shows only then. */
  const paged = $derived(models.length > PAGE_SIZE);

  // A filter nobody can see must not go on narrowing the table: it is dropped with its field.
  $effect(() => {
    if (!paged && filter !== '') filter = '';
  });

  /** The models whose name or identifier holds the filter's words. */
  const matching = $derived.by(() => {
    const text = paged ? filter.trim().toLowerCase() : '';
    return text === ''
      ? sorted
      : sorted.filter(
          (row) =>
            row.name.toLowerCase().includes(text) || row.model.model.toLowerCase().includes(text),
        );
  });
  const totalPages = $derived(Math.max(1, Math.ceil(matching.length / PAGE_SIZE)));
  const currentPage = $derived(Math.min(page, totalPages));
  const rows = $derived(matching.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE));

  function goToProviders(event: MouseEvent): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onGoToProviders();
  }
</script>

<div class="ib-models" data-section="models">
  {#if failure === undefined && models.length > 0}
    <FormSection grouped heading={copy.heading} description={copy.description} />
    {#if paged}
      <div class="ib-models__filter">
        <SearchField
          id="ib-models-filter"
          aria-label={copy.filterLabel}
          placeholder={copy.filterPlaceholder}
          bind:value={filter}
          onValueChange={() => (page = 1)}
        />
      </div>
    {/if}
    {#if matching.length === 0}
      <Text as="p" variant="caption" data-testid="models-no-match">{copy.noMatches}</Text>
    {/if}
    <Table caption={copy.tableLabel} density="comfortable" fit sortable bind:sort>
      <colgroup>
        <!-- The three narrow columns are as wide as their content (a status word is never cut, a
             long list of abilities wraps); Model takes the rest and ends in an ellipsis. -->
        <col />
        <col style="width: 7rem" />
        <col style="width: 5rem" />
        <col style="width: 6rem" />
      </colgroup>
      <Table.Header>
        <Table.Row>
          <Table.HeaderCell label={copy.columns.model} column="model" sortable
            >{copy.columns.model}</Table.HeaderCell
          >
          <Table.HeaderCell label={copy.columns.abilities}
            >{copy.columns.abilities}</Table.HeaderCell
          >
          <Table.HeaderCell label={copy.columns.context} column="context" sortable
            >{copy.columns.context}</Table.HeaderCell
          >
          <Table.HeaderCell label={copy.columns.allowed}>{copy.columns.allowed}</Table.HeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each rows as row (`${row.model.provider}/${row.model.model}`)}
          <Table.Row data-model={`${row.model.provider}/${row.model.model}`}>
            <!-- Below a phone's width the row is the name and its identifier, the status under them,
                 then Abilities and Context as labelled lines (Cinder Table `fit`, COR-2364). -->
            <Table.Cell as="th" class="ib-models__name">
              {row.name}
              {#snippet detail()}
                <code class="ib-models__identifier"
                  ><Text as="span" truncate="end" text={row.model.model} /></code
                >
              {/snippet}
            </Table.Cell>
            <Table.Cell>{formatModelAbilities(row.model)}</Table.Cell>
            <Table.Cell>{formatContext(row.model.contextWindowTokens)}</Table.Cell>
            <Table.Cell stack="status">
              <StatusDot
                status={row.allowed ? 'success' : 'neutral'}
                label={row.allowed ? copy.allowed : copy.notAllowed}
                labelVisible
              />
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table>
    {#if matching.length > PAGE_SIZE}
      <div class="ib-models__pagination">
        <Pagination
          bind:currentPage={() => currentPage, (next) => (page = next)}
          {totalPages}
          totalCount={matching.length}
          aria-label={copy.paginationLabel}
        />
      </div>
    {/if}
  {:else if failure !== undefined}
    <FormSection grouped heading={copy.heading} description={copy.emptyDescription}>
      <ErrorState
        headingLevel={3}
        title={copy.loadFailed.title}
        description={copy.loadFailed.description(failure.providers, failure.status)}
        retryLabel={copy.loadFailed.retry}
        {onRetry}
        data-testid="models-catalog-failed"
      />
    </FormSection>
  {:else}
    <!-- The state alone, in no grouped box and under no "Models" heading (owner report, 2026-11-19). -->
    <EmptyState
      kind="first-use"
      headingLevel={2}
      title={copy.empty.title}
      description={copy.empty.description}
      data-testid="models-empty"
      actions={[{ label: copy.empty.action, href: PROVIDERS_ANCHOR, onclick: goToProviders }]}
    >
      {#snippet icon()}<Cpu aria-hidden="true" />{/snippet}
    </EmptyState>
  {/if}
</div>

<style>
  .ib-models {
    min-inline-size: 0;
  }

  /* The name as a person says it, with the identifier the provider calls it small and monospaced
     under it (board SettingsShell, "Models, provider connected"). */
  .ib-models :global(.ib-models__name) {
    font-weight: var(--cinder-font-semibold);
    text-align: start;
  }

  .ib-models__filter,
  .ib-models__pagination {
    margin-block: var(--cinder-space-3);
  }

  .ib-models__identifier {
    display: block;
    min-inline-size: 0;
    color: var(--cinder-text-muted);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    font-weight: var(--cinder-font-normal);
  }
</style>
