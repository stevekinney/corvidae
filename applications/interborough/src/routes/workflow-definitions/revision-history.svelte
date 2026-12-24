<script lang="ts">
  /**
   * Every saved version of an agent-authored workflow, newest first (`bureau.workflows.history`).
   * A row is the version and when it was saved, then whether it is compatible, what changed and how
   * many runs it has had. Only the version new runs start on is marked, and a version nothing ran
   * says nothing of runs (owner, 2026-12-23).
   */
  import {
    Alert,
    Badge,
    Button,
    CopyButton,
    DataList,
    EdgeToEdgeList,
    EmptyState,
    Skeleton,
    StackedListItem,
  } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
  import { dayAndTime } from '~/src/lib/format/clock.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import { CATALOG_STALE_TIME_MS } from '~/src/lib/workflow-catalog.ts';
  import {
    listWorkflowSavedVersions,
    type SavedWorkflowVersion,
  } from '~/src/lib/workflow-files.ts';
  import { savedChangeSummary } from './workflow-impact.ts';

  interface Props {
    /** The workflow's identifier, which is its file's. */
    id: string;
  }

  let { id }: Props = $props();

  const copy = WORKFLOW_COPY.revisions;

  const revisions = createQuery(
    () => ({
      queryKey: queryKeys.workflowCatalog.savedVersions(id),
      queryFn: ({ signal }) => listWorkflowSavedVersions(id, { signal }),
      // The page already read this list for the tab's count, so mounting the tab does not ask again.
      staleTime: CATALOG_STALE_TIME_MS,
      retry: false,
    }),
    undefined,
  );

  /** What changed in a version, and how many runs it has had when it has had any. */
  function versionFacts(revision: SavedWorkflowVersion): readonly string[] {
    const summary = savedChangeSummary(revision);
    const runs = revision.runs;
    return [
      ...(summary === undefined ? [] : [summary]),
      ...(runs === null || runs.count === 0
        ? []
        : [
            copy.runsOnVersion(
              runs.count,
              runs.lastRunAt === null
                ? undefined
                : dayAndTime(Date.parse(runs.lastRunAt), Date.now()),
            ),
          ]),
    ];
  }
</script>

<section class="weft-workflow-revisions" data-testid="workflow-revisions" aria-label={copy.heading}>
  {#if revisions.isError}
    <Alert variant="danger">
      <p class="weft-workflow-revisions__failure">{copy.failed}</p>
      <Button variant="secondary" size="sm" onclick={() => void revisions.refetch()}
        >{RETRY_LABEL}</Button
      >
    </Alert>
  {:else if revisions.isPending}
    <div role="status" aria-busy="true" aria-label={copy.heading}>
      <Skeleton height="2rem" />
    </div>
  {:else if revisions.data.length === 0}
    <EmptyState
      kind="first-use"
      headingLevel={3}
      title={copy.emptyTitle}
      description={copy.emptyDescription}
    />
  {:else}
    <!-- The rows bleed into the page's gutter, so their text starts on the line the header's does. -->
    <EdgeToEdgeList gutter="var(--weft-outlet-gutter)" class="ib-records__bounded-list">
      <DataList
        items={[...revisions.data]}
        key={(revision: SavedWorkflowVersion) => revision.version}
        aria-label={copy.caption}
      >
        {#snippet children(revision: SavedWorkflowVersion)}
          <StackedListItem data-version={revision.workflowVersion} wrapMeta trailingGlyph>
            {#snippet title()}
              <span data-testid="workflow-revision-title"
                >{copy.versionTitle(revision.version)}</span
              >
            {/snippet}
            {#snippet badge()}
              {#if revision.current}<span class="weft-workflow-revisions__current-badge"
                  ><Badge size="sm" variant="neutral">{copy.current}</Badge></span
                >{/if}
            {/snippet}
            {#snippet time()}
              <time datetime={revision.savedAt}
                >{dayAndTime(Date.parse(revision.savedAt), Date.now())}</time
              >
            {/snippet}
            {#snippet meta()}
              {#snippet verdict()}
                {#if revision.current}<span class="weft-workflow-revisions__current-fact"
                    >{copy.current}</span
                  >{/if}
                <span data-testid="workflow-revision-verdict">
                  {#if revision.compatibility === 'compatible'}
                    {copy.compatible}
                  {:else if revision.compatibility === 'breaking'}
                    <!-- The word alone, in amber: a dot here and none by "Compatible" would start the
                         two verdicts on different lines down the list. -->
                    <span class="weft-workflow-revisions__breaking">{copy.incompatible}</span>
                  {:else}
                    {copy.noComparison}
                  {/if}
                </span>
              {/snippet}
              <RowFacts first={verdict} facts={versionFacts(revision)} kindFirst={false} />
            {/snippet}
            {#snippet trailing()}
              <CopyButton
                appearance="inline"
                value={revision.hash}
                label={copy.copyVersion(revision.version)}
              />
            {/snippet}
          </StackedListItem>
        {/snippet}
      </DataList>
    </EdgeToEdgeList>
    <p class="weft-workflow-revisions__footnote" data-testid="workflow-revisions-footnote">
      {copy.footnote}
    </p>
  {/if}
</section>

<style>
  .weft-workflow-revisions {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    container: weft-workflow-revisions / inline-size;
  }

  /* "Current" stands beside the version. On the narrowest phones it would cut the version's number
     to make room, so there it opens the line under it instead. Only one of the two is ever drawn. */
  .weft-workflow-revisions__current-fact {
    display: none;
    margin-inline-end: var(--cinder-space-2-5);
    font-weight: var(--cinder-font-medium);
  }

  /* The wrapper only hides the badge; it draws no box, so the badge keeps its place on the line. */
  .weft-workflow-revisions__current-badge {
    display: contents;
  }

  @container weft-workflow-revisions (max-width: 20rem) {
    .weft-workflow-revisions__current-badge {
      display: none;
    }

    .weft-workflow-revisions__current-fact {
      display: inline;
    }
  }

  .weft-workflow-revisions__failure {
    margin: 0 0 var(--cinder-space-2);
  }

  .weft-workflow-revisions__breaking {
    color: var(--cinder-status-warning-text);
  }

  .weft-workflow-revisions__footnote {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
</style>
