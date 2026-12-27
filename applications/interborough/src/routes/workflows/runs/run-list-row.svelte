<script lang="ts">
  /**
   * One run on `/runs`, as the status-first two-line row every list shares (Cinder's
   * `StackedListItem`): the status word leads in its fixed column, then the title (two lines at
   * most, the whole title as its tooltip) and the time the run started on line one, and line two
   * says what kind of run it is, which agent ran it and how it went (`runFacts`). The whole row is
   * one link to the run's page; the document router follows its link. A
   * running row keeps its place: its duration follows `now`, and its word changes where it stands.
   */
  import {
    Badge,
    StackedListItem,
    StatusDot,
    type StackedListItemPhoneWidth,
  } from '@lostgradient/cinder';

  import { COST_COPY } from '~/src/application/copy/cost.ts';
  import { RUN_ATTENTION_COPY } from '~/src/application/copy/run-attention.ts';
  import { TASK_COPY } from '~/src/application/copy/tasks.ts';
  import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
  import { clockTime } from '~/src/lib/format/clock.ts';
  import { formatAttemptsCost } from '~/src/lib/format/cost.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { router, workflowDetailPath } from '~/src/lib/router.svelte.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import { runFacts, runStatusWord, type RunRow } from './run-rows.ts';

  interface Props {
    /** The run. */
    row: RunRow;
    /** The clock a wait and a running duration are counted to, in epoch milliseconds. */
    now: number;
    /** The IANA zone the times are written in: the viewer's. */
    zone: string;
    /** The name an agent goes by, from its identifier. */
    agentLabel: (agentName: string) => string;
    /** The title of a plugin, for a run its trigger started; the identifier is said without one. */
    pluginTitle?: ((plugin: string) => string | undefined) | undefined;
    /** When a schedule runs, by its identifier, which a schedule's chat run says (row 53l). */
    scheduleCadence?: ((scheduleId: string) => string | undefined) | undefined;
    /** The Workflow page includes the current step for a signal wait and schedule cadence for completed runs. */
    workflowPage?: boolean;
    viewer?: string | undefined;
    /**
     * Which width decides the row's phone form (Cinder's `phoneWidth`): the Runs list, which fills
     * the page's content column, follows the window, so on a tablet beside the navigation rail the
     * status still leads in its column (05x). Default `row`, the row's own width.
     */
    phoneWidth?: StackedListItemPhoneWidth;
    /** What holds a schedule from starting its due run, which that run's row says (row 10h). */
    scheduleHolds?:
      ((scheduleId: string, agentName: string | null) => readonly string[]) | undefined;
    /**
     * Where the row leads, when not to the run's own page: a workflow's Runs tab opens each run
     * under the workflow it belongs to.
     */
    href?: string | undefined;
    /**
     * Whether the row opens. A run only the workflow engine holds is the engine's page, which a
     * caller who may not read the engine would find missing; its row then does not open, and says why.
     */
    readable?: boolean;
  }

  let {
    row,
    now,
    zone,
    agentLabel,
    pluginTitle = undefined,
    scheduleCadence = undefined,
    workflowPage = false,
    viewer = undefined,
    scheduleHolds = undefined,
    phoneWidth = 'row',
    href = undefined,
    readable = true,
  }: Props = $props();

  const word = $derived(runStatusWord(row, now));
  const statusLabel = $derived(
    workflowPage && word === 'Waiting for a signal'
      ? WORKFLOW_COPY.page.runs.waitingSignalLabel
      : undefined,
  );
  // Line two keeps what the run was; why the row does not open is the row's own description, so a
  // line cut short never drops it first.
  const facts = $derived(
    runFacts(row, {
      now,
      zone,
      agentLabel,
      workflowPage,
      ...(viewer === undefined ? {} : { viewer }),
      ...(pluginTitle === undefined ? {} : { pluginTitle }),
      ...(scheduleCadence === undefined ? {} : { scheduleCadence }),
      ...(scheduleHolds === undefined ? {} : { scheduleHolds }),
    }),
  );
  // The Cost column (COR-2525): the run's cost text (COR-3266), or nothing at all for a run with no
  // cost and none known to be missing, so it never shows "$0.00" or a dash. An instance of a workflow
  // file says the sum of its steps that have a cost, as "At least" when a step has none.
  const cost = $derived(formatAttemptsCost(row.cost ?? null));
  // A phone's row has no room for a column beside its time at large text, so the cost ends line
  // two, which takes a line of its own when it does not fit beside the status (`wrapMeta`), and the row
  // never grows wider than the screen.
  const phone = $derived(phoneViewport.current);
  // Each state the run asks for attention in is a badge after the title (COR-2528): a stalled or a
  // looping run is a warning, a run over the spend threshold a danger. The title gives way to them.
  const attention = $derived(row.attention ?? []);
</script>

{#snippet attentionBadges()}
  {#each attention as state (state)}
    <Badge
      size="xs"
      variant={state === 'overspending' ? 'danger' : 'warning'}
      data-attention={state}
      title={RUN_ATTENTION_COPY.badgeTitles[state]}>{RUN_ATTENTION_COPY.badges[state]}</Badge
    >
  {/each}
{/snippet}
{#snippet lockedNote()}{TASK_COPY.list.engineRunLocked}{/snippet}
{#snippet costCell()}
  <span
    class="ib-run-list-cost"
    class:ib-run-list-cost--line={phone}
    data-testid="run-cost"
    title={row.cost?.partial === true && row.cost.costUsd !== null
      ? COST_COPY.partialNote
      : COST_COPY.column}
    aria-label={cost === undefined ? undefined : COST_COPY.rowLabel(cost)}>{cost}</span
  >
{/snippet}

<StackedListItem
  data-run={row.id}
  data-status={word}
  {phoneWidth}
  {...readable ? {} : { description: lockedNote }}
  {...readable ? { href: router.href(href ?? workflowDetailPath(row.id)) } : {}}
  tooltip={row.title}
  metaTooltip={facts.join('\n')}
  {...attention.length === 0 ? {} : { badge: attentionBadges }}
  wrapMeta
  {...cost === undefined || phone ? {} : { trailing: costCell }}
>
  {#snippet status()}<StatusDot
      {word}
      {...statusLabel === undefined ? {} : { label: statusLabel }}
    />{/snippet}
  {#snippet title()}{row.title}{/snippet}
  {#snippet time()}
    <time datetime={new Date(row.startedAt).toISOString()}>{clockTime(row.startedAt, zone)}</time>
  {/snippet}
  {#snippet meta()}
    <RowFacts {facts} last={phone && cost !== undefined ? costCell : undefined} />
  {/snippet}
</StackedListItem>

<style>
  /* The Cost column: figures right-aligned in the row's last column. On a phone it is the row's
     last line and reads from the start, like the line above it. */
  .ib-run-list-cost {
    display: inline-block;
    max-inline-size: 100%;
    min-inline-size: 0;
    text-align: end;
    font-variant-numeric: tabular-nums;
    /* The cost wraps inside the row, so large text or a long sum never widens the page. */
    white-space: normal;
    overflow-wrap: anywhere;
    /* The size of the time beside it: what a run cost is never louder than when it ran. */
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }

  .ib-run-list-cost:not(.ib-run-list-cost--line) {
    inline-size: 100%;
  }

  .ib-run-list-cost--line {
    text-align: start;
  }
</style>
