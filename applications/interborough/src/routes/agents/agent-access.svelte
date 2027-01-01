<script lang="ts">
  /**
   * The Access tab of an agent's page (board PageAgent, rows 38l to 40c; board ResponsiveAndDark,
   * rows 07a and 07b; sweeps S32, S65 and W34).
   *
   * A toolbar with a search, a segment per source counting its tools, and at the right the one
   * allowed count ("3 of 9 allowed"). Under it one table of the tools, in collapsible groups by
   * source, each row with a leading allow box, the tool's name and identifier, what it does, its
   * risk in muted words and an Asks select; then the Skills group; then Guardrails and spend: the
   * plugin guardrails as boxes and the spend limit per chat.
   *
   * Each change saves at once as a new version (`agent-access-state.svelte.ts`): the row shows its
   * own spinner while the write is in flight, and goes back with a line that says so when it fails.
   * After a save the toolbar says "Saved as Version 5" beside the count, and a toast says the same
   * with View versions, which opens Settings, where the versions are. At rest the tab says nothing
   * about saving.
   *
   * While the server does not answer, the tab draws the offline banner itself and keeps the old
   * table at full contrast; the boxes, the selects and the spend field go inert and say why when
   * focused, and the page holds Edit back too, while the search and the segments still work.
   *
   * A change is sent so that it arrives though the page is left before the answer
   * (`outliving-fetch.ts`). While one can't be, because it waits behind another or is too large, the
   * tab asks before it is left (COR-3748).
   *
   * A file that changed on disk under the tab is read again: once no write is waiting, a hash the
   * tab did not write itself rebuilds the table. An agent defined in code that the page can change
   * (a built-in agent, or a running plugin's, COR-2229) saves each change as the next version of its
   * overrides instead (`agent-overrides.ts`), and its skills, which overrides do not carry, stay as
   * they are. A plugin's agent that is a file, or whose plugin is disabled, shows the same table
   * read-only, and its one line of note says why.
   */
  import {
    Alert,
    Banner,
    Button,
    Checkbox,
    ConfirmDialog,
    EmptyState,
    FilterBar,
    NumberInput,
    SectionHeading,
    Skeleton,
    Spinner,
    StaleRegion,
    Table,
    VisuallyHidden,
    type FilterSegment,
  } from '@lostgradient/cinder';
  import { Check } from '@lucide/svelte';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { tick, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';

  import {
    CONNECTION_MAX_ATTEMPTS,
    CONNECTION_RETRY_LABEL,
    connectionBannerPreset,
    getConnection,
  } from '~/src/application/connection.svelte.ts';
  import { shieldPresses } from '~/src/lib/press-shield.ts';
  import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
  import { CONNECTION_COPY, RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { restartActivity } from '~/src/application/restart/host-restart-flow.svelte.ts';
  import { hasToastHost, showToast } from '~/src/application/toast-host.svelte';
  import {
    agentFaultOf,
    getAgentCatalog,
    listAgentVersions,
    updateAgent,
    type AgentDetail,
    type AgentFault,
  } from '~/src/lib/agent-definitions.ts';
  import { agentTabPath, isAgentTabPath, pluginOfAgent } from '~/src/lib/agent-paths.ts';
  import { listGuardrails } from '~/src/lib/bureau-guardrails.ts';
  import { OutlivingRequests } from '~/src/lib/outliving-fetch.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { LeaveGuard, router } from '~/src/lib/router.svelte.ts';
  import { LIMIT_BOUNDS } from '~/src/routes/agent-editor/agent-editor-state.svelte.ts';
  import { humanizeName } from '~/src/lib/plugin-presentation.ts';
  import AgentAccessFailure, { failureWords } from './agent-access-failure.svelte';
  import AgentAccessGroupRow from './agent-access-group-row.svelte';
  import AgentAccessSkills from './agent-access-skills.svelte';
  import {
    AgentAccessState,
    groupAccessRows,
    matchesAccessRow,
    type AccessWriter,
  } from './agent-access-state.svelte.ts';
  import AgentAccessToolRow from './agent-access-tool-row.svelte';
  import type { AgentDocuments } from './agent-documents.svelte.ts';
  import type { OverridesWriter } from './agent-overrides.ts';
  import AgentPluginNote from './agent-plugin-note.svelte';
  import { useAgentTabStale } from './agent-tab-stale.ts';

  interface Props {
    /** The agent's identifier. */
    id: string;
    /** The agent as the Bureau shows it, once read; for a code agent the page changes, its definition with its overrides applied. */
    detail: AgentDetail | undefined;
    /** The plugin's title, as Settings › Plugins shows it, for the line that names the plugin. */
    pluginTitle?: string;
    /** Whether the agent's plugin is disabled, so its table is read-only and says why. */
    unavailable?: boolean;
    /**
     * Set for a code agent the page changes (COR-2229): each change is saved as a version of the
     * agent's overrides through `write`, not to a file, and `ownTools` are the tools it states
     * itself, which a person who took one away can allow again.
     */
    overrides?:
      | {
          readonly write: OverridesWriter;
          readonly ownTools: readonly string[];
          /** What the agent states itself that an override would replace whole, so the tab holds it. */
          readonly keptOwn: readonly ('approvals' | 'guardrails')[];
        }
      | undefined;
    /** The agent's reference documents as its page read them, which every save sends back (COR-3670). */
    documents?: AgentDocuments | undefined;
    /** Told of each save. It answers `true` when the page says itself what the save came to. */
    onSaved?: (() => boolean) | undefined;
  }

  let {
    id,
    detail,
    pluginTitle = '',
    unavailable = false,
    overrides,
    documents,
    onSaved,
  }: Props = $props();

  const copy = AGENT_PAGE_COPY.access;
  const spendFormat: Intl.NumberFormatOptions = { maximumSignificantDigits: 21 };
  const spendInputText = new SvelteMap<'chat' | 'run', string>();
  const queryClient = useQueryClient();
  const connection = getConnection();
  const toasts = hasToastHost();
  const plugin = $derived(pluginOfAgent(id));

  const catalog = createQuery(
    () => ({
      queryKey: queryKeys.agents.catalog(),
      queryFn: ({ signal }) => getAgentCatalog({ signal }),
      retry: false,
    }),
    undefined,
  );

  const installedGuardrails = createQuery(
    () => ({
      queryKey: queryKeys.guardrails.list(),
      queryFn: ({ signal }) => listGuardrails({ signal }),
      retry: false,
    }),
    undefined,
  );

  // The tab draws the connection banner itself, under the agent's header (row 40b), and while the
  // server does not answer the page holds Edit back as it does for a tab showing old data (row 40c).
  $effect(() => connection.claimBanner());
  const markStale = useAgentTabStale();
  $effect(() => {
    if (!connection.unreachable) return;
    return markStale();
  });

  /** The version the last save made, once known; `undefined` until something here saved. */
  let savedRevision = $state<number | null | undefined>(undefined);

  /** What follows a write that failed, beside what its row says (`agent-access-failure.svelte`). */
  function refuse(fault: AgentFault): void {
    if (fault.kind === 'document-changed') void documents?.refuse(fault.message);
    if (fault.kind !== 'stale') return;
    // The row went back; the agent is read again, and the table filled again once no write waits.
    void queryClient.invalidateQueries({ queryKey: queryKeys.agents.definition(id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.agents.overrides(id) });
  }

  /** Says which version a save made: beside the count, and in a toast with View versions (row 39h). */
  async function announce(hash: string): Promise<void> {
    let revision: number | null = null;
    try {
      const versions = await queryClient.fetchQuery({
        queryKey: queryKeys.agents.versions(id),
        queryFn: ({ signal }) => listAgentVersions(id, { signal }),
        staleTime: 0,
        retry: false,
      });
      revision =
        (versions.find((version) => version.hash === hash) ?? versions[0])?.revision ?? null;
    } catch {
      revision = null;
    }
    savedRevision = revision;
    if (!toasts) return;
    showToast(copy.saved(revision), {
      variant: 'success',
      action: {
        label: copy.viewVersions,
        onAction: () => router.navigate(agentTabPath(id, 'settings')),
      },
    });
  }

  const requests = new OutlivingRequests();

  /**
   * One row's write: the whole definition over the state the tab holds, and what follows it. It is
   * sent once: a write the Bureau refuses is the person's to make again, over what the table shows.
   */
  const write: AccessWriter = async (expectedHash, definition, filled, revision) => {
    try {
      // A code agent's change is a version of its overrides; an agent file's is a write to the file.
      const writer = overrides?.write;
      const { fetch } = requests;
      const result = await (writer === undefined
        ? updateAgent(id, expectedHash, definition, {
            documentsRead: documents?.read,
            fetch,
            revision,
          })
        : writer(expectedHash, definition, filled, { fetch, revision }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.overrides(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.definition(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.definitions() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.revisions(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.agents.list() });
      if (onSaved?.() !== true) void announce(result.hash);
      return result;
    } catch (error) {
      refuse(agentFaultOf(error));
      throw error;
    }
  };

  let form = $state<AgentAccessState | undefined>();
  let root = $state<HTMLElement>();

  /** Why a change went back, above the table, while its own row isn't shown to say it. */
  let problem = $state<string>();
  // An effect, so that a row that opens its line in the same step has said so.
  $effect(() => {
    const failure = form?.failureElsewhere;
    problem = failure && failureWords(failure);
  });

  // Asked only while leaving could lose a change: one write alone arrives though the page is gone.
  const canLoseAChange = (): boolean => form?.waitsToSend === true || requests.canBeLost;
  const guard = new LeaveGuard(canLoseAChange);
  $effect(() => {
    const stop = guard.attach();
    return () => {
      stop();
      void askUntilSent(form);
    };
  });

  /**
   * The changes go on being sent when the tab is gone and the application isn't, as after Back to
   * another tab of the agent. Until the last one is sent, the browser still asks before the document
   * goes, which would end them.
   */
  async function askUntilSent(left: AgentAccessState | undefined): Promise<void> {
    if (left === undefined || !left.busy) return;
    const ask = (event: BeforeUnloadEvent): void => {
      if (left.waitsToSend || requests.canBeLost) event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    await left.idle();
    window.removeEventListener('beforeunload', ask);
  }

  // An open question ends with its cause: once every change is answered there is nothing to lose, so
  // the page goes on to where the person was going, or stays for the line of a change that failed.
  // This runs before the table is filled again below, which would take the failed changes with it.
  $effect(() => {
    if (!guard.asking || form === undefined || form.busy || guard.guarding) return;
    const failed = form.lastChangesFailed;
    untrack(() => {
      endedByItself = { failed, letPressesThrough: shieldPresses() };
      if (failed) guard.stay();
      else leaveForDestination();
      void endUnseen();
    });
  });

  /** A question that was not on the screen yet has no closing movement to wait for. */
  async function endUnseen(): Promise<void> {
    await tick();
    if (document.querySelector('dialog[open]') === null) questionGone();
  }

  /** The question the page ended by itself, until it is gone from the screen. */
  let endedByItself: { failed: boolean; letPressesThrough: () => void } | undefined;

  /**
   * The question is gone from the screen: its closing movement ended, or the tab was left. Presses
   * reach the page again from here on. After a change that went back, the focus goes to the reason,
   * not to the control that had it, which the same Enter or Space would switch on.
   */
  function questionGone(): void {
    const ended = endedByItself;
    endedByItself = undefined;
    ended?.letPressesThrough();
    if (ended?.failed === true) root?.querySelector<HTMLElement>('[data-refused]')?.focus();
  }
  $effect(() => questionGone);

  function leaveForDestination(): void {
    guard.leave({ keep: isAgentTabPath(id, guard.destination) });
  }

  // The table is filled from the file, and filled again when the file moves to a state this tab did
  // not write last, once no write of its own is waiting. A refetch that answers with what the tab
  // wrote or was filled from, or with an older read of the file, keeps the table as it is.
  $effect(() => {
    const loaded = detail;
    const offered = catalog.data;
    // Read here, so a file read while a write waited is taken up once the last write answers.
    const waiting = form?.busy ?? false;
    if (loaded === undefined || offered === undefined || waiting) return;
    untrack(() => {
      if (form?.isBehind(loaded) === false) return;
      // A code agent's overrides carry no skills, so its skills stay as they are; its own tools
      // are offered again once taken away. Why a change went back is said until the next change.
      const refusal = form?.refusal;
      spendInputText.clear();
      form = AgentAccessState.from(
        loaded,
        offered,
        plugin === null || overrides !== undefined ? write : undefined,
        overrides === undefined
          ? undefined
          : {
              ownTools: overrides.ownTools,
              namespace: plugin ?? undefined,
              skillsEditable: false,
              // Any change to the tools drops the Asks the agent states itself, as a change to the Asks does.
              toolsEditable: !overrides.keptOwn.includes('approvals'),
              approvalsEditable: !overrides.keptOwn.includes('approvals'),
              guardrailsEditable: !overrides.keptOwn.includes('guardrails'),
            },
      );
      if (form !== undefined) form.refusal = refusal;
    });
  });

  // The toolbar: the search, the source segment, and which groups are folded.
  let typed = $state('');
  let segment = $state('all');
  const collapsed = new SvelteSet<string>();

  function toggle(group: string): void {
    if (collapsed.has(group)) collapsed.delete(group);
    else collapsed.add(group);
  }

  const groups = $derived(form === undefined ? [] : groupAccessRows(form.rows));

  function replaceAsks(state: AgentAccessState): void {
    const approvals = new Map(state.approvals);
    const replaced = state.approvalsReplaced;
    void state.change({
      key: 'approvals',
      subject: AGENT_PAGE_COPY.plugin.replaceAsks,
      restored: AGENT_PAGE_COPY.plugin.overridableKept(['approvals']),
      apply: () => state.replaceApprovals(),
      onSaved: () => {
        state.toolsEditable = true;
        state.approvalsEditable = true;
      },
      undo: () => {
        state.approvals.clear();
        for (const [tool, approval] of approvals) state.approvals.set(tool, approval);
        state.approvalsReplaced = replaced;
      },
    });
  }
  const segments = $derived<FilterSegment[]>([
    { value: 'all', label: copy.all, count: form?.totalCount ?? 'pending' },
    ...groups.map((group) => ({
      value: group.key,
      label: group.label ?? copy.notInCatalogGroup,
      count: group.rows.length,
    })),
  ]);
  /** The groups the segment and the search leave, each with the rows the search matches. */
  const shown = $derived(
    groups
      .filter((group) => segment === 'all' || group.key === segment)
      .map((group) => ({
        ...group,
        matching: group.rows.filter((row) => matchesAccessRow(row, typed)),
      }))
      .filter((group) => typed.trim() === '' || group.matching.length > 0),
  );

  // The installed guardrails an agent file can list, once each (one serves several families), and
  // those the file lists that none offers now. A `memory` guardrail guards the host's memory, and
  // no agent lists it.
  const guardrailChoices = $derived.by(() => {
    const offered = new Map<string, string>();
    for (const guardrail of installedGuardrails.data ?? []) {
      if (guardrail.family === 'memory') continue;
      if (!offered.has(guardrail.id)) offered.set(guardrail.id, guardrail.description);
    }
    const listed = (form?.guardrails ?? []).filter((guardrail) => !offered.has(guardrail));
    return [
      ...[...offered].map(([guardrail, description]) => ({ id: guardrail, description })),
      ...listed.map((guardrail) => ({ id: guardrail, description: copy.guardrailMissing })),
    ];
  });

  /** A guardrail's name for a person: the part of its id after the plugin, read as words. */
  function guardrailName(guardrail: string): string {
    return humanizeName(guardrail.slice(guardrail.indexOf(':') + 1));
  }

  function turn(state: AgentAccessState, guardrail: string, on: boolean): void {
    void state.change({
      key: `guardrail:${guardrail}`,
      subject: guardrailName(guardrail),
      restored: on ? copy.restoredOff : copy.restoredOn,
      apply: () => state.setGuardrail(guardrail, on),
      undo: () => state.setGuardrail(guardrail, !on),
    });
  }

  /** Keeps the editor's exact text until NumberInput has judged it on blur. */
  function spendInput(field: 'chat' | 'run'): Attachment<HTMLInputElement> {
    return (input) => {
      const update = () => {
        spendInputText.set(field, input.value);
      };
      input.addEventListener('input', update);
      return () => input.removeEventListener('input', update);
    };
  }

  function acceptSpendValue(
    state: AgentAccessState,
    field: 'chat' | 'run',
    value: number | null,
  ): void {
    const text = field === 'chat' ? state.spendPerChat : state.spendPerRun;
    const rawText = spendInputText.get(field) ?? text;
    spendInputText.delete(field);
    const next =
      value === null && rawText.trim() !== '' ? rawText : value === null ? '' : String(value);
    if (field === 'chat') state.spendPerChat = next;
    else state.spendPerRun = next;
    commitSpend(state, field);
  }

  /** Saves one typed spend limit when the field is left, unless it is one the Bureau would refuse. */
  function commitSpend(state: AgentAccessState, field: 'chat' | 'run'): void {
    const next = field === 'chat' ? state.spendPerChat : state.spendPerRun;
    const before = field === 'chat' ? state.spendApplied : state.spendRunApplied;
    const limit = field === 'chat' ? state.spendLimit : state.spendRunLimit;
    if (
      limit === undefined ||
      next.trim() === before.trim() ||
      (field === 'run' && limit === null && state.spendLimit !== null)
    ) {
      return;
    }
    void state.change({
      key: field === 'chat' ? 'spend-chat' : 'spend-run',
      subject: field === 'chat' ? copy.spendSubject : copy.spendRunSubject,
      restored: before.trim() === '' ? copy.noLimit : `${before.trim()} ${copy.spendUnit}`,
      apply: () => {
        if (field === 'chat') {
          state.spendPerChat = next;
          state.spendApplied = next;
        } else {
          state.spendPerRun = next;
          state.spendRunApplied = next;
        }
      },
      undo: () => {
        if (field === 'chat') {
          state.spendPerChat = before;
          state.spendApplied = before;
        } else {
          state.spendPerRun = before;
          state.spendRunApplied = before;
        }
      },
    });
  }

  function numericValue(text: string): number | null {
    const trimmed = text.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const spendError = $derived(
    form?.spendLimit === undefined && form !== undefined && form.spendPerChat !== form.spendApplied
      ? AGENT_EDITOR_COPY.limits.errors.spend(LIMIT_BOUNDS.spendUsd)
      : '',
  );
  const spendRunError = $derived(
    form?.spendRunLimit === null && form.spendLimit !== null
      ? copy.spendRunRequiresChatClear
      : form?.spendRunLimit === undefined &&
          form !== undefined &&
          form.spendPerRun !== form.spendRunApplied
        ? AGENT_EDITOR_COPY.limits.errors.spend(LIMIT_BOUNDS.spendUsd)
        : '',
  );
</script>

<!-- A row's own state beside its control: a spinner while its write is in flight. -->
{#snippet saving(key: string)}
  {#if form?.saves.get(key)?.kind === 'saving'}
    <span class="ib-access-row__saving" data-testid="agent-access-saving">
      <Spinner size="sm" label={copy.saving} />
      <span aria-hidden="true">{copy.saving}</span>
    </span>
  {/if}
{/snippet}

<!-- The line under a control whose save failed, with Try again (row 39k). -->
{#snippet failure(key: string)}
  {@const failed = form?.failureOf(key)}
  {#if form !== undefined && failed !== undefined}
    <div data-failed={key}>
      <AgentAccessFailure {form} failure={failed} />
    </div>
  {/if}
{/snippet}

{#snippet table(state: AgentAccessState)}
  <div class="ib-access-toolbar">
    <FilterBar
      aria-label={copy.toolbarLabel}
      {segments}
      segmentValue={segment}
      segmentsLabel={copy.sourceLabel}
      searchQuery={typed}
      searchPlaceholder={copy.searchPlaceholder}
      searchAriaLabel={copy.searchLabel}
      onSegmentChange={(value) => (segment = value)}
      onSearchChange={(query) => (typed = query)}
    />
    <p class="ib-access-toolbar__count" data-testid="agent-access-count" aria-live="polite">
      {#if savedRevision !== undefined && !state.busy}
        <span class="ib-access-toolbar__saved" data-testid="agent-access-saved">
          <Check aria-hidden="true" size={14} />
          {copy.saved(savedRevision)}
        </span>
      {/if}
      <span>{copy.toolCount(state.allowedCount, state.totalCount)}</span>
    </p>
  </div>

  {#if state.rows.length === 0}
    <EmptyState
      kind="first-use"
      headingLevel={3}
      title={copy.noToolsTitle}
      description={copy.noToolsDescription}
    />
  {:else if shown.length === 0}
    <EmptyState
      kind="filtered"
      headingLevel={3}
      title={copy.noMatchTitle}
      description={copy.noMatchDescription}
      onClearFilters={() => {
        typed = '';
        segment = 'all';
      }}
      clearFiltersLabel={copy.clearSearch}
    />
  {/if}

  <!-- The table fits its pane: a skill's description or name can be one long word, which wraps in
  its column instead of widening the table. Below 640px Cinder stacks each row into a card. -->
  <Table
    caption={copy.tableCaption}
    density="condensed"
    fit
    class="ib-access-table"
    data-testid="agent-access-table"
  >
    <Table.Header>
      <Table.Row>
        <Table.HeaderCell class="ib-access-table__allow" label={copy.columns.allow}
          ><VisuallyHidden>{copy.columns.allow}</VisuallyHidden></Table.HeaderCell
        >
        <Table.HeaderCell label={copy.columns.tool}>{copy.columns.tool}</Table.HeaderCell>
        <Table.HeaderCell label={copy.columns.does}>{copy.columns.does}</Table.HeaderCell>
        <Table.HeaderCell label={copy.columns.risk} class="ib-access-table__risk"
          >{copy.columns.risk}</Table.HeaderCell
        >
        <Table.HeaderCell label={copy.columns.asks} class="ib-access-table__asks"
          >{copy.columns.asks}</Table.HeaderCell
        >
      </Table.Row>
    </Table.Header>
    {#each shown as group (group.key)}
      <Table.Body data-group-body={group.key}>
        <AgentAccessGroupRow
          group={group.key}
          label={group.label ?? copy.notInCatalogGroup}
          count={copy.groupCount(state.allowedAmong(group.rows), group.rows.length)}
          collapsed={collapsed.has(group.key)}
          onToggle={() => toggle(group.key)}
        />
        {#if !collapsed.has(group.key)}
          {#each group.matching as tool (tool.name)}
            <AgentAccessToolRow form={state} {tool} />
          {/each}
        {/if}
      </Table.Body>
    {/each}
    {#if segment === 'all'}
      <AgentAccessSkills
        form={state}
        {typed}
        collapsed={collapsed.has('skills')}
        onToggle={() => toggle('skills')}
      />
    {/if}
  </Table>

  <section
    class="ib-agent-section ib-access-guardrails"
    aria-label={copy.guardrailsHeading}
    data-testid="agent-access-guardrails"
  >
    <SectionHeading level={2} title={copy.guardrailsHeading} />
    <fieldset class="ib-access-guardrails__set">
      <legend class="ib-access-guardrails__legend">{copy.guardrailsLabel}</legend>
      {#if installedGuardrails.isError}
        <Alert variant="danger">
          <p>{copy.guardrailsLoadFailed}</p>
          <Button variant="secondary" size="sm" onclick={() => void installedGuardrails.refetch()}
            >{RETRY_LABEL}</Button
          >
        </Alert>
      {:else if installedGuardrails.isPending}
        <Skeleton height="3rem" />
      {:else if guardrailChoices.length === 0}
        <p class="ib-agent-note">{copy.noGuardrails}</p>
      {:else}
        {#each guardrailChoices as choice (choice.id)}
          {@const on = state.hasGuardrail(choice.id)}
          <div class="ib-access-guardrail" data-guardrail={choice.id}>
            <div class="ib-access-guardrail__control">
              <Checkbox
                id={`access-guardrail-${choice.id}`}
                label={guardrailName(choice.id)}
                description={choice.description}
                checked={on}
                disabled={!state.guardrailsEditable ||
                  (!on && choice.description === copy.guardrailMissing)}
                mutating
                data-changes
                onCheckedChange={(next) => turn(state, choice.id, next)}
              />
              {@render saving(`guardrail:${choice.id}`)}
            </div>
            {@render failure(`guardrail:${choice.id}`)}
          </div>
        {/each}
      {/if}
      <p class="ib-agent-note">{copy.guardrailsNote}</p>
    </fieldset>

    <div class="ib-access-spend" data-testid="agent-access-spend">
      <NumberInput
        id="access-spend-per-chat"
        label={copy.spendLabel}
        description={copy.spendNote}
        placeholder={copy.spendPlaceholder}
        value={numericValue(state.spendPerChat)}
        format={spendFormat}
        error={spendError}
        disabled={!state.editable}
        readonly={connection.unreachable}
        aria-disabled={connection.unreachable ? 'true' : undefined}
        title={connection.unreachable ? CONNECTION_COPY.changesOff : undefined}
        data-changes
        adornment={copy.spendUnit}
        inputAttachment={spendInput('chat')}
        onValueChange={(value) => acceptSpendValue(state, 'chat', value)}
      />
      {@render saving('spend-chat')}
      {@render failure('spend-chat')}
      <NumberInput
        id="access-spend-per-run"
        label={copy.spendRunLabel}
        value={numericValue(state.spendPerRun)}
        format={spendFormat}
        error={spendRunError}
        disabled={!state.editable}
        readonly={connection.unreachable}
        aria-disabled={connection.unreachable ? 'true' : undefined}
        title={connection.unreachable ? CONNECTION_COPY.changesOff : undefined}
        data-changes
        adornment={copy.spendUnit}
        inputAttachment={spendInput('run')}
        onValueChange={(value) => acceptSpendValue(state, 'run', value)}
      />
      {@render saving('spend-run')}
      {@render failure('spend-run')}
    </div>
  </section>
{/snippet}

<div class="ib-agent-access" data-testid="agent-access" bind:this={root}>
  {#if connection.unreachable && !restartActivity.active}
    <Banner
      preset={connectionBannerPreset(connection)}
      retryLabel={CONNECTION_RETRY_LABEL}
      subject={copy.offlineSubject}
      dataUpdatedAt={connection.lastHealthyAt}
      retryInSeconds={connection.retryInSeconds}
      attempt={connection.browserOffline || connection.attempt === 0
        ? undefined
        : connection.attempt}
      maxAttempts={CONNECTION_MAX_ATTEMPTS}
      onRetry={() => void connection.retryNow()}
    />
  {/if}
  {#if catalog.isError}
    <Alert variant="danger">
      <p>{copy.loadFailed}</p>
      <Button variant="secondary" size="sm" onclick={() => void catalog.refetch()}
        >{RETRY_LABEL}</Button
      >
    </Alert>
  {:else if detail !== undefined && detail.source === 'file' && detail.definition === null}
    <Alert variant="warning">
      <p>{copy.invalid}</p>
    </Alert>
  {:else if form === undefined}
    <div role="status" aria-busy="true" aria-label={copy.heading}>
      <Skeleton height="8rem" />
    </div>
  {:else}
    {#if overrides !== undefined}
      <AgentPluginNote {plugin} title={pluginTitle} mode="editable" kept={overrides.keptOwn} />
      {#if overrides.keptOwn.includes('approvals') && !form.approvalsReplaced}
        <div class="ib-agent-replace-asks">
          <Button
            variant="secondary"
            size="sm"
            data-changes
            onclick={() => {
              if (form !== undefined) replaceAsks(form);
            }}>{AGENT_PAGE_COPY.plugin.replaceAsks}</Button
          >
        </div>
      {/if}
    {:else if plugin !== null}
      <AgentPluginNote
        {plugin}
        title={pluginTitle}
        mode={unavailable ? 'unavailable' : 'read-only'}
      />
    {:else if !form.editable}
      <p class="ib-agent-note" data-testid="agent-built-in">{copy.builtIn}</p>
    {/if}
    {#if problem !== undefined}
      <div tabindex="-1" data-refused>
        <Alert variant="danger" dismissible onDismiss={() => (problem = undefined)}>
          <p>{problem}</p>
        </Alert>
      </div>
    {/if}
    <StaleRegion stale={connection.unreachable} reason={CONNECTION_COPY.changesOff}>
      {@render table(form)}
    </StaleRegion>
  {/if}
</div>

<!-- Asked before the tab is left while a change may not arrive without it (COR-3748). -->
<ConfirmDialog
  bind:open={guard.asking}
  title={copy.leave.title}
  description={copy.leave.description}
  confirmLabel={copy.leave.confirm}
  cancelLabel={copy.leave.stay}
  destructive
  onCancel={() => guard.stay()}
  onConfirm={leaveForDestination}
  onExitComplete={questionGone}
/>
