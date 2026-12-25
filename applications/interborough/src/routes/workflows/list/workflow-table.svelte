<script lang="ts">
  /**
   * Workflow list table (plan §9.2 T2.1). Compositional Cinder `Table`
   * family, not `DataTable`: `DataTable` interpolates `row[column.key]` as
   * plain text (verified against `data-table.svelte` — no snippet/cell-
   * renderer support) and its own README says "Avoid When: composing a
   * bespoke table layout with custom cell markup — use the compositional
   * Table family directly." This row needs a status badge, a copyable
   * truncated id, tag chips, and (scaffolded) selection checkboxes — real
   * cell content `DataTable` cannot render, so this uses `Table` +
   * `Table.Row`/`Table.Cell` directly, per that guidance.
   *
   * Column widths mirror the actual "Workflow list" screen markup in
   * `design/Weft UI.dc.html` (`grid-template-columns:36px 116px 220px
   * 150px 1fr 92px 92px 70px`) — NOT the `110px 1fr 150px…` string in
   * `design/README.md`, which is that file's own paraphrase but is actually
   * the *Schedule* list's grid (`Weft UI.dc.html` line ~931); the
   * `.dc.html` markup is PROJECT-BRIEF's pixel-fidelity source of truth.
   * Cinder sizes status, revision and updated by their content while Type and
   * Workflow ID share the remaining space. The
   * table fits its container at every width (Cinder's `fit`), and below its
   * stack width each row stacks as flat lines: the workflow's name leads (the
   * row header, a link to the run) with its age at the end, then its status,
   * with the step a failed run stopped at, and what started it, then, only when it is so, that it
   * ran a version that is not the active one. The run identifier, the
   * revision and the tags are on the run's own page (owner, 2026-12-23). On a page of one
   * workflow's runs the name would repeat the heading, so the row leads with when it started,
   * and a stacked one says there, in place of its age, that the version it ran is not the active
   * one.
   * The name is what a person calls the workflow, with its type in the title. The name is the row's
   * primary text in the normal face; the run identifier is secondary monospace
   * text on one line. One that does not fit is cut in the middle, so its start and its end still tell
   * it apart, with the whole of it in the title and in the copy button (owner, 2026-12-25). The tags people gave a run are small chips
   * under the name that show whole and wrap; the system's own are not listed, and
   * the one that says what started the run is said in words. Revision holds a shortened revision (the repeated
   * `sha256:` prefix dropped) on one line, and its comparison badge ends with
   * an ellipsis beside its own tooltip. One Updated column carries the run's
   * age and, in its time's title and for assistive technology, when it was
   * created.
   *
   * No column is sortable: weft's list order is server-fixed
   * (`createdAt desc, id asc` — plan Ground Truth), so there is no sort
   * call to wire a clickable header to; making a header LOOK sortable with
   * nothing behind it would be worse than no affordance.
   *
   * ## Revision column (WFT-117)
   *
   * Shows each row's own persisted `WorkflowSummary.revision` — never
   * `undefined` collapsed to a blank cell, always an explicit "Unpinned"
   * text badge for a pre-revision-pinning (legacy) record, so a missing
   * value never reads as a loading glitch. When the parent supplies
   * `revisionComparison` (COR-15), each pinned row also carries an
   * active-versus-bound badge ("Active" / "Differs from active"). The table
   * stays presentational: the parent (`workflow-list.svelte`) owns the
   * fetching — one `weft.workflows.active.get` per DISTINCT workflow type
   * on the page, via `createActiveRevisionComparisons` — so this component
   * still needs no query client and renders standalone.
   */
  import { Badge, CopyButton, formatDateTime, Table, Tooltip } from '@lostgradient/cinder';
  import type { WorkflowSummary } from '@lostgradient/weft';

  import { formatRelativeTime, truncateId, truncateRevision } from '~/src/lib/format/index.ts';
  import { router, workflowDetailPath, workflowRunPath } from '~/src/lib/router.svelte.ts';
  import type { RevisionActiveComparison } from '~/src/lib/workflow-revision.ts';
  import type { WorkflowFileRun } from '~/src/lib/workflow-files.ts';
  import RevisionComparisonBadge from '../revision-comparison-badge.svelte';
  import { isSystemTag } from '../runs/run-tags.ts';
  import { STARTED_BY_LABELS, startedByWords } from '../runs/started-by.ts';
  import { workflowRunStatusWord } from '~/src/lib/status.ts';
  import { workflowTypeName } from '~/src/lib/workflow-type-name.ts';
  import StatusLabel from '~/src/lib/status-label.svelte';

  interface WorkflowTableProps {
    rows: readonly WorkflowSummary[];
    /** Every row is a run of the one workflow the page names, so a row leads with when it started. */
    oneType?: boolean;
    /**
     * Scaffold-only bulk selection (plan §9.2: "bulk-select checkboxes …
     * SCAFFOLD only — count + disabled actions"). The checkboxes themselves
     * are fully functional (selecting rows is harmless, reversible local UI
     * state); it is the resulting bulk ACTION buttons in
     * `bulk-selection-bar.svelte` that render disabled-with-reason — the
     * server's dry-run/confirmation-token bulk flow is Phase 8, not this
     * track's. `undefined` hides the selection column entirely.
     */
    selectedIds?: Set<string> | undefined;
    onSelectionChange?: ((next: Set<string>) => void) | undefined;
    /** Ids that arrived live since the page was last fetched, for a brief highlight (plan §10.5: "new rows highlight briefly"). */
    recentlyChangedIds?: ReadonlySet<string>;
    /** How a row's persisted revision compares to its type's active revision (COR-15). Omitted: no comparison badge is shown. */
    revisionComparison?: (type: string, revision: string | undefined) => RevisionActiveComparison;
    workflowOrigins?: ReadonlyMap<
      string,
      Extract<NonNullable<WorkflowFileRun['origin']>, { kind: 'agent-run' }>
    >;
  }

  let {
    rows,
    oneType = false,
    selectedIds,
    onSelectionChange,
    recentlyChangedIds,
    revisionComparison,
    workflowOrigins,
  }: WorkflowTableProps = $props();

  /** The tags a person gave the run. The schedule record Interborough runs tags its own schedule. */
  function peopleTags(tags: readonly string[]): string[] {
    const own = tags.includes('origin:system');
    return tags.filter((tag) => !isSystemTag(tag) && !(own && tag.startsWith('schedule:')));
  }

  /** The characters of a run identifier that always show at its end; the styles leave room for 8. */
  const IDENTIFIER_END = 8;

  const selectionEnabled = $derived(selectedIds !== undefined);
  const allSelected = $derived(
    selectionEnabled && rows.length > 0 && rows.every((row) => selectedIds?.has(row.id)),
  );
  const someSelected = $derived(
    selectionEnabled && !allSelected && rows.some((row) => selectedIds?.has(row.id)),
  );

  function toggleAll(next: boolean): void {
    onSelectionChange?.(next ? new Set(rows.map((row) => row.id)) : new Set());
  }

  function toggleRow(id: string, next: boolean): void {
    if (!selectedIds) return;
    const nextSet = new Set(selectedIds);
    if (next) nextSet.add(id);
    else nextSet.delete(id);
    onSelectionChange?.(nextSet);
  }
</script>

<!-- Below its stack width the table stacks as flat rows (Cinder's `fit`): the name is the title. -->
<!-- Keyed: Cinder's rows read `selectable` once, as they mount, so a window widened from a phone's
     would otherwise gain the checkbox column's width with no checkbox cell in it. -->
{#key selectionEnabled}
  <Table caption="Workflows" selectable={selectionEnabled} fit class="weft-workflows-table">
    <Table.Header {allSelected} {someSelected} onSelectAll={toggleAll}>
      <Table.Row>
        <Table.HeaderCell
          label="Status"
          sizing="content"
          class="weft-workflows-table__status-heading">Status</Table.HeaderCell
        >
        <Table.HeaderCell
          label={oneType ? 'Started' : 'Type'}
          class="weft-workflows-table__type-heading"
          >{oneType ? 'Started' : 'Type'}</Table.HeaderCell
        >
        <Table.HeaderCell label="Workflow ID">Workflow ID</Table.HeaderCell>
        <Table.HeaderCell label="Revision" sizing="content">Revision</Table.HeaderCell>
        <Table.HeaderCell label="Updated" align="right" sizing="content">Updated</Table.HeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each rows as row (row.id)}
        {@const selected = selectedIds?.has(row.id) ?? false}
        {@const workflowOrigin = workflowOrigins?.get(row.id)}
        {@const tags = peopleTags(row.tags ?? [])}
        {@const startedBy = startedByWords(row.tags ?? [])}
        {@const comparison =
          row.revision === undefined ? undefined : revisionComparison?.(row.type, row.revision)}
        <Table.Row
          {...recentlyChangedIds?.has(row.id) ? { class: 'weft-workflows-table__row--recent' } : {}}
          {...selectionEnabled
            ? {
                selected,
                selectionLabel: `Select workflow ${truncateId(row.id)}`,
                onSelectedChange: (next: boolean) => toggleRow(row.id, next),
              }
            : {}}
        >
          <Table.Cell stack="status">
            <span class="weft-workflows-table__status">
              <span class="weft-workflows-table__status-words">
                <StatusLabel word={workflowRunStatusWord(row.status)} />
                {#if row.failedStep !== undefined}
                  <span class="weft-workflows-table__status-step"
                    >at the {row.failedStep.label} step</span
                  >
                {/if}
              </span>
              {#if workflowOrigin === undefined && startedBy !== undefined}
                <!-- A stacked row's one line for its state and its cause; the ID cell says it on a wide one. -->
                <span class="weft-workflows-table__status-origin">{startedBy}</span>
              {/if}
              {#if comparison === 'stale' && !oneType}
                <span class="weft-workflows-table__status-note">Not the active version</span>
              {/if}
            </span>
          </Table.Cell>
          <Table.Cell as="th" clamp={false} class="weft-workflows-table__run-name">
            <!-- A stacked row hides its identifier, so its link says it: many runs share a name. -->
            <a
              class="weft-workflows-table__run-link"
              title={row.type}
              href={router.href(workflowRunPath(row.type, row.id))}
              >{oneType ? formatDateTime(row.createdAt) : workflowTypeName(row.type)}<span
                class="weft-workflows-table__link-id cinder-sr-only">, {row.id}</span
              ></a
            >
            {#if tags.length > 0}
              <span class="weft-workflows-table__tags">
                {#each tags as tag (tag)}
                  <span class="weft-workflows-table__tag">{tag}</span>
                {/each}
              </span>
            {/if}
          </Table.Cell>
          <Table.Cell
            stack="plain"
            class={`weft-workflows-table__id-column${workflowOrigin === undefined ? '' : ' weft-workflows-table__id-column--called'}`}
          >
            <span class="weft-workflows-table__id-cell">
              <span class="weft-workflows-table__id-line">
                <code class="weft-workflows-table__id" title={row.id}
                  ><span class="weft-workflows-table__id-start"
                    >{row.id.slice(0, -IDENTIFIER_END)}</span
                  >{row.id.slice(-IDENTIFIER_END)}</code
                >
                <CopyButton value={row.id} label={`Copy workflow ID ${row.id}`} />
              </span>
              {#if workflowOrigin !== undefined}
                <span class="weft-workflows-table__origin">
                  <span>
                    <span class="weft-workflows-table__origin-label"
                      >{STARTED_BY_LABELS['agent-run']}</span
                    >, {workflowOrigin.agentId}
                  </span>
                  <a href={router.href(workflowDetailPath(workflowOrigin.runId))}>Calling run</a>
                </span>
              {:else if startedBy !== undefined}
                <span class="weft-workflows-table__origin weft-workflows-table__origin--wide"
                  >{startedBy}</span
                >
              {/if}
            </span>
          </Table.Cell>
          <Table.Cell stack="plain" class="weft-workflows-table__revision-column">
            {#if row.revision !== undefined}
              <span class="weft-workflows-table__revision-cell">
                <Tooltip
                  class="weft-workflows-table__revision-tooltip"
                  text={`Revision (exact executable artifact): ${row.revision}`}
                >
                  <code class="weft-workflows-table__revision"
                    >{truncateRevision(row.revision)}</code
                  >
                </Tooltip>
                {#if comparison !== undefined}
                  <RevisionComparisonBadge quiet {comparison} />
                {/if}
              </span>
            {:else}
              <Badge variant="neutral" size="xs">Unpinned</Badge>
            {/if}
          </Table.Cell>
          <Table.Cell align="right" stack="end">
            {#if comparison === 'stale' && oneType}
              <span class="weft-workflows-table__status-note">Not the active version</span>
            {/if}
            <span
              class={[
                'weft-workflows-table__time',
                oneType && 'weft-workflows-table__time--repeats',
              ]}
              title={`Updated ${new Date(row.updatedAt).toISOString()}. Created ${new Date(row.createdAt).toISOString()}.`}
            >
              {formatRelativeTime(row.updatedAt)}
              <span class="weft-workflows-table__created"
                >, created {formatRelativeTime(row.createdAt)}</span
              >
            </span>
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table>
{/key}
