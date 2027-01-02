<script lang="ts">
  /**
   * The agent editor (`/agents/new`, `/agents/:agent/edit`): creates an agent, or edits and deletes one, and lists the versions of it that have run.
   *
   * An agent is a Markdown file. The page reads it with its `hash`, builds the form once from what
   * it read, and names that hash in every write, so a file that changed on disk since is never
   * overwritten: the write is refused and the page says the agent changed outside Interborough,
   * with a reload that discards unsaved edits. A file that is gone is the not-found state, which
   * the view frame owns, so the page asks the frame to look again. A write that succeeds lands on
   * the agent's page, and a delete lands on the list.
   *
   * One Save sits in the form's sticky bar, after Cancel; ⌘Enter submits from anywhere on the page.
   * Save stays enabled (W35): a submit marks the fields that stop a save and focuses the first one,
   * and sends nothing until they are fixed. While a save is in flight the bar says "Saving…" and
   * Save is in its loading state; a save with no answer after {@link SAVE_TIMEOUT_MS} is stopped,
   * and the page says it could not confirm the save, keeps what was typed, and offers Try again and
   * Cancel (row 14x). It never says saved without the server's answer. A save the server fails
   * says so above the form, with what was typed still in it (row 42w). There is no draft and
   * nothing to publish: under the heading, a new agent's form says what an agent is (row 41a), and
   * an agent that exists says that a change is saved as a new version and that running chats keep
   * the version they started with (row 41q), naming the version a save in flight makes (row 43k).
   * The sticky bar says which version the agent is at (row 41y). The file line gives the file's
   * path relative to the Interborough home, with the full path in a tooltip and a copy button (row
   * 41r). While the agent is read, the form is placeholders with a Save that cannot be pressed
   * (rows 43h, 43i); the top bar's trail names the agent once it is read (row 41q).
   *
   * Leaving a form that differs from what was saved asks first (rows 42o, 42p), through the
   * router's {@link LeaveGuard}: Cancel, the breadcrumb, a link in the shell, back and forward, and
   * closing the tab. A save that lands, and a delete, go on without asking.
   *
   * What the form offers comes from `bureau.agents.catalog` and nothing else, and the A2A
   * switch is saved with the rest of the definition. A catalog with no model offers
   * nothing a save could use, so the page shows where to configure a provider instead of the form,
   * with Cancel in the header and no Save (row 42a). A new agent's catalog that fails to load
   * builds the form anyway, with the model field saying so and a Try again that keeps what was
   * typed (row 42v); the view frame's probe has already read the catalog once, so this is a read
   * that failed after it.
   *
   * Try it chats with the form as it stands, saved or not (`agent-try-drawer.svelte`), and nothing
   * is written. At desktop width it is a panel always open beside the form (row 41n); below 1024px
   * it is a secondary "Try it" button in the header beside the title (row 43t) that opens a 360px
   * right sheet on a tablet (row 44a) and a bottom sheet on a phone (row 43x). Closing the sheet
   * keeps the transcript for the next opening (rows 43z, 44b). A new agent's subtitle drops "beside
   * the form" on a tablet and the whole Try it clause on a phone (rows 44a, 43u).
   *
   * `/agents/new?from=<agent>` is Duplicate: the form for a new agent, filled from that agent (a
   * file agent's definition whole, a built-in agent's own statement of itself, `agent-copy.ts`). It
   * is named and created like any new agent, and a taken identifier is refused the same way.
   */
  import { onMount, tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import {
    Alert,
    Button,
    Combobox,
    CodeLocation,
    ConfirmDialog,
    CopyButton,
    Input,
    PageHeader,
    Segment,
    SegmentedControl,
    Skeleton,
    Tooltip,
  } from '@lostgradient/cinder';
  import { HttpClientError } from '@lostgradient/weft/client';
  import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';

  import { usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import {
    AGENT_EDITOR_COPY,
    AGENT_PAGE_COPY,
    AGENT_SETUP_COPY,
    droppedBehaviorWords,
  } from '~/src/application/copy/agents.ts';
  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import { hasToastHost, showToast } from '~/src/application/toast-host.svelte';
  import {
    agentFaultOf,
    addAgentReference,
    AGENT_IDENTIFIER_MAX_LENGTH,
    AGENT_IDENTIFIER_PATTERN,
    agentSetupNeeded,
    codexSetupNeeded,
    createAgent,
    deleteAgent,
    getAgentCatalog,
    getAgentDefinition,
    getAgentRenameImpact,
    hasAvailableModel,
    listAgentVersions,
    renameAgent,
    unavailableHereText,
    updateAgent,
    type AgentCatalog,
    type AgentDetail,
    type AgentFault,
  } from '~/src/lib/agent-definitions.ts';
  import { agentEditPath, agentPath } from '~/src/lib/agent-paths.ts';
  import { shortcuts } from '~/src/lib/shortcuts.ts';
  import { getSettings } from '~/src/lib/bureau-settings.ts';
  import { agentFilePath, agentRelativePath, getHostPaths } from '~/src/lib/host-paths.ts';
  import { getProviders } from '~/src/lib/host-providers.ts';
  import { keyedByOccurrence } from '~/src/lib/list-keys.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { phoneViewport as phoneScreen } from '~/src/lib/phone-viewport.svelte.ts';
  import { LeaveGuard, router } from '~/src/lib/router.svelte.ts';
  import { restrictionsOf } from './agent-editor-models.ts';
  import { MODEL_POLICY_KEY } from '~/src/routes/settings/settings-controls.ts';
  import { dependentsLine } from '~/src/routes/agents/agent-settings.ts';
  import {
    AgentEditorState,
    RESERVED_IDENTIFIER,
    type ModelContext,
  } from './agent-editor-state.svelte.ts';
  import { copyIdentifierOf, copySeedOf } from './agent-copy.ts';
  import { getCodexModelChoices } from '~/src/lib/host-codex.ts';
  import AgentEditorCodexSetup from './agent-editor-codex-setup.svelte';
  import AgentEditorForm from './agent-editor-form.svelte';
  import AgentEditorLoading from './agent-editor-loading.svelte';
  import AgentEditorNoProvider from './agent-editor-no-provider.svelte';
  import AgentTryDrawer from './agent-try-drawer.svelte';
  import {
    TRY_BOTTOM_SHEET_QUERY,
    TRY_SHEET_QUERY,
    tryPlacementOf,
  } from './agent-try-session.svelte.ts';
  import { SAVE_TIMEOUT_MS } from './agent-editor-save.ts';
  import AgentDeleteDialog from '~/src/routes/agents/agent-delete-dialog.svelte';
  import { AgentDocuments } from '~/src/routes/agents/agent-documents.svelte.ts';
  import AgentSetupNotice from '~/src/routes/agents/agent-setup-notice.svelte';

  interface Props {
    /** The identifier of the agent to edit; absent on `/agents/new`. */
    id?: string | undefined;
  }

  let { id }: Props = $props();

  const copy = AGENT_EDITOR_COPY;
  /** The cold New-agent Model control's loading label (row 42u). */
  const MODEL_LOADING_LABEL = 'Loading models';
  /** Cinder's standard delayed recovery affordance for a read that has not returned. */
  const MODEL_STILL_LOADING_MILLISECONDS = 10_000;
  const queryClient = useQueryClient();

  // One page belongs to one agent: the outlet mounts a new page when the path changes.
  const agentId = untrack(() => id);
  // The agent a new agent is copied from (Duplicate), when the address names one.
  const copiedFrom = untrack(() => (id === undefined ? router.search.get('from') : null));

  // What the page reads once and then holds. A background refetch must not replace a form the
  // person is typing in, so nothing here refetches on its own and the form is built once.
  const stable = {
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    retry: false,
  } as const;

  // While the catalog offers no model, coming back to the window reads it again: a person who left
  // to connect a provider returns to the form. Once it offers one, the form is built from it and a
  // refetch must not change its choices.
  const catalog = createQuery(() => ({
    ...stable,
    refetchOnWindowFocus: () => {
      const cached = queryClient.getQueryData<AgentCatalog>(queryKeys.agents.catalog());
      return cached !== undefined && !hasAvailableModel(cached);
    },
    queryKey: queryKeys.agents.catalog(),
    queryFn: ({ signal }) => getAgentCatalog({ signal }),
  }));

  const detail = createQuery(() => ({
    ...stable,
    queryKey: queryKeys.agents.definition(agentId ?? ''),
    queryFn: ({ signal }) => getAgentDefinition(agentId ?? '', { signal }),
    enabled: agentId !== undefined,
  }));
  const codex = createQuery(() => ({
    queryKey: ['host', 'codex', 'models'],
    queryFn: ({ signal }) => getCodexModelChoices(signal),
    // A saved Codex agent that names no payer runs on whichever one Codex uses, which this says.
    enabled: agentId === undefined || detail.data?.definition?.codex != null,
    retry: false,
  }));
  const codexOffered = $derived(agentId === undefined && codex.data?.enabled === true);

  // The frame admitted this route before constructing the editor. Read its separately seeded
  // display name once without observing or configuring the frame or mutable detail queries.
  const frameDisplayName = untrack(() =>
    queryClient.getQueryData<string>(queryKeys.agents.displayName(agentId ?? '')),
  );

  const source = createQuery(() => ({
    ...stable,
    queryKey: queryKeys.agents.definition(copiedFrom ?? ''),
    queryFn: ({ signal }) => getAgentDefinition(copiedFrom ?? '', { signal }),
    enabled: copiedFrom !== null,
  }));

  // What narrows the model field besides the catalog: the host's providers, to name the ones with
  // no key, and the model policy, to leave out what it forbids. The page works without either, and
  // offers what the catalog lists. The page marks a forbidden model in advance; the Bureau is what
  // refuses a save that names one, and the page shows that refusal like any other.
  const providers = createQuery(() => ({
    ...stable,
    queryKey: queryKeys.hostProviders(),
    queryFn: ({ signal }) => getProviders({ signal }),
  }));
  const policy = createQuery(() => ({
    ...stable,
    queryKey: queryKeys.settings.snapshot(),
    queryFn: ({ signal }) => getSettings({ signal }),
  }));

  /** Both have answered, one way or the other, so the form is built from what they said. */
  const modelContextSettled = $derived(!providers.isPending && !policy.isPending);

  function modelContext(
    providersData: typeof providers.data,
    policyData: typeof policy.data,
  ): ModelContext {
    return {
      hostProviders: providersData?.providers,
      ...(policyData === undefined
        ? {}
        : { restrictions: restrictionsOf(policyData.values[MODEL_POLICY_KEY]) }),
    };
  }

  // Where the file is. The page works without it, so a host that does not say shows the path
  // relative to the state directory.
  const hostPaths = createQuery(() => ({
    ...stable,
    queryKey: queryKeys.hostPaths(),
    queryFn: ({ signal }) => getHostPaths({ signal }),
  }));

  // The latest saved version, for the line under the heading. The page works without it.
  const versions = createQuery(() => ({
    ...stable,
    queryKey: queryKeys.agents.versions(agentId ?? ''),
    queryFn: ({ signal }) => listAgentVersions(agentId ?? '', { signal }),
    enabled: agentId !== undefined,
  }));
  const latestVersion = $derived(versions.data?.[0]);

  let editor = $state<AgentEditorState>();
  const toasts = hasToastHost();
  /** The reference documents the form was filled with, which its save sends back (COR-3670). */
  const documents = new AgentDocuments(() => readAgain(copiedFrom ?? agentId ?? ''));
  /**
   * The agent `name` as it is now, for the page too, or `undefined` when it can't be read. Asked past
   * the query, whose own read can be cancelled by the next one and then answers what it had before.
   */
  async function readAgain(name: string): Promise<AgentDetail | undefined> {
    try {
      const read = await getAgentDefinition(name);
      queryClient.setQueryData(queryKeys.agents.definition(name), read);
      return read;
    } catch {
      return undefined;
    }
  }
  /** The last save landed, and the agent still can't run. */
  let savedStillWaits = $state(false);
  /** A write was refused because the file changed on disk after the form was filled. */
  let stale = $state(false);
  /** A write failed for a reason the person can act on, in the Bureau's words. */
  let failure = $state<{ readonly title: string; readonly message: string } | null>(null);
  /** Why the last document could not be added, and whether a save waited for it (COR-3748). */
  let documentFailure = $state<{
    readonly title: string;
    readonly message: string;
    readonly name: string;
    readonly heldSave: boolean;
  } | null>(null);
  /** The last save was not made; why, in the words of the bar, or `null` when a notice or field says it. */
  let refusedSave = $state<{ readonly reason: string | null } | null>(null);
  /** A save had no answer within {@link SAVE_TIMEOUT_MS}, so the page stopped waiting (row 14x). */
  let timedOut = $state(false);
  let confirmingDelete = $state(false);
  let confirmingRename = $state(false);
  let renameTo = $state('');
  let renameError = $state<string | undefined>();
  let stagedIdentifier = $state<string | null>(null);
  let deleteError = $state<string | undefined>();
  let trying = $state(false);
  // Where Try it is drawn: beside the form at desktop width, else a sheet the header opens.
  const sheetViewport = new MediaQuery(TRY_SHEET_QUERY, false);
  const phoneViewport = new MediaQuery(TRY_BOTTOM_SHEET_QUERY, false);
  const tryPlacement = $derived(tryPlacementOf(sheetViewport.current, phoneViewport.current));
  const newAgentSubtitle = $derived(
    tryPlacement === 'beside'
      ? copy.newAgent.subtitle
      : tryPlacement === 'right'
        ? copy.try.subtitleTablet
        : copy.try.subtitlePhone,
  );

  /** A new agent with no copy to fill it: the form that can be built before the catalog has loaded. */
  const freshAgent = agentId === undefined && copiedFrom === null;

  /** The candidate under review, distinct from the accepted ID staged for the next Save. */
  const renameCandidate = $derived(renameTo.trim());
  const renameCandidateValid = $derived(
    renameCandidate !== '' &&
      renameCandidate !== RESERVED_IDENTIFIER &&
      renameCandidate.length <= AGENT_IDENTIFIER_MAX_LENGTH &&
      AGENT_IDENTIFIER_PATTERN.test(renameCandidate),
  );
  const renameNeedsImpact = $derived(
    renameCandidateValid && renameCandidate !== editor?.identifier,
  );
  let activeRenamePreview: readonly ['agents', 'rename-impact', string, string] | undefined;
  // The preview is keyed by both IDs. A new candidate receives no prior candidate's cached impact,
  // and the query signal aborts its read when it closes or the candidate changes.
  const renameImpact = createQuery(() => ({
    queryKey: ['agents', 'rename-impact', agentId ?? '', renameCandidate],
    queryFn: ({ signal }) => getAgentRenameImpact(agentId ?? '', renameCandidate, { signal }),
    enabled: confirmingRename && agentId !== undefined && renameNeedsImpact,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  }));
  $effect(() => {
    const next =
      confirmingRename && renameNeedsImpact
        ? (['agents', 'rename-impact', agentId ?? '', renameCandidate] as const)
        : undefined;
    const previous = activeRenamePreview;
    if (previous !== undefined && previous.join('\u0000') !== next?.join('\u0000')) {
      void queryClient.cancelQueries({ queryKey: previous });
      queryClient.removeQueries({ queryKey: previous });
    }
    activeRenamePreview = next;
  });
  const renameImpactReady = $derived(
    renameNeedsImpact &&
      renameImpact.data !== undefined &&
      !renameImpact.isFetching &&
      !renameImpact.isError,
  );
  const renameIsBlocked = $derived(
    renameImpactReady && (renameImpact.data?.blocked.length ?? 0) > 0,
  );
  const renameCanStage = $derived(
    renameCandidateValid &&
      (renameCandidate === editor?.identifier || (renameImpactReady && !renameIsBlocked)),
  );
  const renameImpactDescription = $derived.by(() => {
    if (!renameCandidateValid) return copy.newAgent.identifierHint;
    if (renameCandidate === editor?.identifier) return copy.edit.pendingIdDescription;
    if (renameImpact.isError) return copy.edit.renameImpact.unavailable;
    if (!renameImpactReady) return copy.edit.renameImpact.loading;
    const rewritten = dependentsLine(renameImpact.data?.rewrites);
    return rewritten === ''
      ? copy.edit.renameImpact.noRewrites
      : copy.edit.renameImpact.rewrites(rewritten);
  });

  // Leaving a form that differs from what it was built with asks first (rows 42o, 42p).
  const leaveGuard = new LeaveGuard(() => editor?.changed === true || stagedIdentifier !== null);
  $effect(() => leaveGuard.attach());

  // Builds the form once, when everything it is filled from has arrived. A reload builds it again.
  // A catalog with no model builds none, and a provider added since is picked up when the catalog is
  // read again: the form's choices are fixed when it is built. A new agent's form is built without
  // the catalog when it fails to load, and adopts the catalog, keeping what was typed, once a retry
  // reads it (row 42v).
  $effect(() => {
    const catalogData = catalog.data;
    const offerCodex = codexOffered;
    const catalogFailed = catalog.isError;
    const detailData = detail.data;
    const sourceData = source.data;
    const settled = modelContextSettled;
    const context = modelContext(providers.data, policy.data);
    untrack(() => {
      if (!settled) return;
      if (editor?.catalogMissing === true && catalogData !== undefined) {
        // A catalog with no model has nothing to fill the form from: the no-provider state shows.
        editor =
          offerCodex || hasAvailableModel(catalogData)
            ? editor.withCatalog(catalogData, context)
            : undefined;
        return;
      }
      if (editor === undefined && catalogData === undefined && catalogFailed && freshAgent) {
        editor = AgentEditorState.withoutCatalog(context);
        return;
      }
      if (editor !== undefined || catalogData === undefined) return;
      // A saved agent remains editable enough to try its current definition when every provider
      // is disconnected. `AgentTryDrawer` replaces its composer with the shared connection row;
      // only a fresh form needs a selectable model to be constructed, or a copy of an agent that
      // brings none of its own.
      if (
        !offerCodex &&
        !hasAvailableModel(catalogData) &&
        agentId === undefined &&
        !bringsWorker(sourceData)
      )
        return;
      if (agentId === undefined && copiedFrom !== null) {
        const seed = sourceData === undefined ? null : copySeedOf(sourceData);
        if (seed !== null && sourceData !== undefined) {
          documents.take(sourceData);
          editor = AgentEditorState.copy(
            seed,
            copyIdentifierOf(copiedFrom),
            catalogData,
            context,
            copiedFrom,
          );
        }
      } else if (agentId === undefined) {
        editor = AgentEditorState.create(catalogData, context);
      } else if (detailData !== undefined && isEditable(detailData)) {
        documents.take(detailData);
        editor = AgentEditorState.edit(detailData, catalogData, context);
      }
    });
  });

  /**
   * Whether a copy of `agent` runs on a Worker this person paired, so it needs no provider here
   * (COR-3670). To everybody else that Worker isn't paired, and a copy can't choose it.
   */
  function bringsWorker(agent: AgentDetail | undefined): boolean {
    return (
      agent?.definition?.worker !== undefined &&
      agent.definition.worker !== null &&
      agentSetupNeeded(agent)?.kind !== 'pair'
    );
  }

  /** Whether the form can show the agent: a ready one, or one that waits for anything but Codex. */
  function isEditable(agent: AgentDetail): boolean {
    if (agent.definition === null) return false;
    const waits = agentSetupNeeded(agent);
    return agent.state === 'ready' || (waits !== undefined && waits.kind !== 'codex');
  }

  const invalidAgent = $derived(
    detail.data?.state === 'invalid' && !isEditable(detail.data) ? detail.data : undefined,
  );
  /** What a saved agent waits for before it runs, said above its form (COR-3670). */
  const setup = $derived(agentSetupNeeded(detail.data));
  /** Why this kind of host never runs the agent (COR-3660). */
  const refusedHere = $derived(unavailableHereText(invalidAgent?.problem));
  /** What Codex needs before the agent runs, when only its payer is missing (COR-3265). */
  const setupNeeded = $derived(
    invalidAgent !== undefined && setup?.kind === 'codex' ? setup.message : undefined,
  );

  /** The same of the agent being copied, while the form still makes a Codex agent that keeps its payer. */
  const payerNeeded = $derived(
    editor?.keptPayer === undefined ? undefined : codexSetupNeeded(source.data?.problem),
  );

  const filePath = $derived.by(() => {
    const identifier = invalidAgent?.id ?? editor?.identifier ?? '';
    if (identifier === '') return '';
    const directory = hostPaths.data?.agentDirectory ?? copy.fallbackDirectory;
    return agentFilePath(directory, identifier);
  });

  /** A sentence of the host's in parts, so that what it writes in backticks reads as code. */
  function codeParts(message: string): { readonly text: string; readonly code: boolean }[] {
    const pieces = message.split('`');
    // An odd backtick at the end opens nothing.
    return pieces.map((text, index) => ({
      text,
      code: index % 2 === 1 && index < pieces.length - 1,
    }));
  }

  /** The file's path relative to the Interborough home, which reads the same on every host. */
  const relativePath = $derived(agentRelativePath(invalidAgent?.id ?? editor?.identifier ?? ''));

  /** The agent's name as its file says it now, not as it is being typed. */
  const savedName = $derived(detail.data?.name ?? frameDisplayName ?? agentId ?? '');

  // The top bar's trail reads "Agents, Tool runner, Edit" once the agent is read (row 41q).
  usePageLabel(() => ({
    path: agentPath(agentId ?? ''),
    label: agentId === undefined ? undefined : detail.data?.name,
  }));

  const heading = $derived(
    agentId === undefined ? copy.createHeading : copy.editHeading(savedName),
  );

  /** The hash a write names: the one the form was filled from. */
  const currentHash = $derived(editor?.hash ?? detail.data?.hash ?? null);

  /** A file that is gone, or never was: the frame owns that state, so it is asked to look again. */
  function agentIsGone(): void {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.view('agent-editor', agentId ?? null),
    });
  }

  /**
   * Says why a write failed. `serverWords`, given for a save, is what a fault the Bureau did not sort
   * says instead of its own message: the status and that what was typed is still here (row 42w).
   */
  function failWith(fault: AgentFault, title: string, serverWords?: string): void {
    if (fault.kind === 'other' && serverWords !== undefined) {
      failure = { title, message: serverWords };
      return;
    }
    switch (fault.kind) {
      case 'stale':
        stale = true;
        return;
      case 'not-found':
        agentIsGone();
        return;
      case 'document-changed':
        void documents.refuse(fault.message);
        return;
      case 'identifier-taken':
        // Only a create names an identifier; the field shows the answer.
        editor?.markIdentifierTaken(fault.reason);
        return;
      case 'forbidden':
        failure = { title, message: copy.forbidden };
        return;
      case 'rejected':
      case 'other':
        failure = { title, message: fault.message };
        return;
    }
  }

  function wasWritten(): void {
    void queryClient.invalidateQueries({ queryKey: ['agents'] });
  }

  /** The status a failed save answered with, or `undefined` when the server did not answer. */
  function statusOf(error: unknown): number | undefined {
    return error instanceof HttpClientError ? error.status : undefined;
  }

  /** Why a save was not made, as the bar says it; `null` for a fault a notice or a field explains. */
  function reasonOf(fault: AgentFault, status: number | undefined): string | null {
    if (fault.kind === 'forbidden') return copy.forbidden;
    if (fault.kind === 'rejected') return fault.message;
    return fault.kind === 'other' ? copy.edit.notSaved.serverFailure(status) : null;
  }

  /** What the bar says of a save that was not made, until one is or the reason is dismissed. */
  const notSaved = $derived.by(() => {
    if (timedOut) return copy.newAgent.timedOut;
    if (stale) return copy.edit.notSaved.changedElsewhere;
    if (documentFailure?.heldSave === true) {
      return copy.edit.notSaved.document(documentFailure.name);
    }
    if (refusedSave === null) return undefined;
    const { reason } = refusedSave;
    return reason === null ? copy.try.notSavedYet : copy.edit.notSaved.because(reason);
  });

  // The save in flight: its request, so a save that times out can be stopped, and its clock.
  let saveRequest: AbortController | undefined;
  let saveClock: ReturnType<typeof setTimeout> | undefined;

  function stopSaveClock(): void {
    if (saveClock !== undefined) clearTimeout(saveClock);
    saveClock = undefined;
  }

  /** No answer in time: stop waiting, and say the save could not be confirmed (row 14x). */
  function saveTimedOut(): void {
    saveClock = undefined;
    timedOut = true;
    saveRequest?.abort();
  }

  /**
   * The document on its way in, until the agent was read again with it, which a save needs to name
   * that document. It answers whether a save may follow: the document was added or canceled.
   */
  let arrival: Promise<boolean> | undefined;
  /** Save was pressed while a document is on its way in, so the save is sent once it is there. */
  let waitsForDocument = $state(false);
  let left = false;

  /** Reads the agent `name` again, and holds the document just added to it for the next save. */
  async function takeUpAdded(name: string, path: string, content: string): Promise<void> {
    const read = await readAgain(name);
    if (read !== undefined) documents.add(path, content, read);
  }

  function send(form: AgentEditorState, signal: AbortSignal): Promise<{ readonly id: string }> {
    const options = { signal, documentsRead: documents.read };
    if (form.mode === 'create') {
      return createAgent(form.identifier, form.toDefinition(), options, form.copyOf);
    }
    if (stagedIdentifier !== null && stagedIdentifier !== form.identifier) {
      return renameAgent(
        form.identifier,
        stagedIdentifier,
        form.hash ?? '',
        options,
        form.toDefinition(),
      ).then((result) => ({ id: result.to }));
    }
    return updateAgent(form.identifier, form.hash ?? '', form.toDefinition(), options);
  }

  const save = createMutation(() => ({
    mutationFn: (form: AgentEditorState) => {
      saveRequest = new AbortController();
      return send(form, saveRequest.signal);
    },
    onMutate: () => {
      failure = null;
      documentFailure = null;
      refusedSave = null;
      timedOut = false;
      savedStillWaits = false;
      stopSaveClock();
      // poll-reason: timer
      saveClock = setTimeout(saveTimedOut, SAVE_TIMEOUT_MS);
    },
    onSettled: () => stopSaveClock(),
    onSuccess: async (result) => {
      // The server answered, so the save is confirmed, even when it answered after the page stopped waiting.
      stopSaveClock();
      timedOut = false;
      const waited = setup !== undefined;
      documents.saved();
      if (waited && (await stillWaits(result.id))) return;
      wasWritten();
      leaveGuard.release();
      router.navigate(agentPath(result.id));
    },
    onError: (error) => {
      // A save the page stopped waiting for already says so; the abort is not a second failure.
      if (timedOut) return;
      const fault = agentFaultOf(error);
      refusedSave = { reason: reasonOf(fault, statusOf(error)) };
      if (
        editor?.codex &&
        fault.kind === 'rejected' &&
        fault.message.includes('Choose a folder that exists on this computer.')
      ) {
        editor.codexFolderRejected = true;
        void focusField('agent-codex-folder');
        return;
      }
      failWith(fault, copy.saveFailed, copy.newAgent.serverError(statusOf(error)));
    },
  }));

  /**
   * After a save of an agent that waited (COR-3670): whether it still does. The person then stays with
   * the form, as the save left it, and reads why; otherwise the notice says the agent can run now.
   */
  async function stillWaits(savedId: string): Promise<boolean> {
    const saved = await readAgain(savedId);
    // The save landed all the same; the agent's own page says what became of it.
    if (saved === undefined) return false;
    const reason = agentSetupNeeded(saved);
    if (reason === undefined) {
      if (toasts) showToast(AGENT_SETUP_COPY.runs(saved.name), { variant: 'success' });
      return false;
    }
    if (savedId !== agentId) {
      if (toasts) showToast(`${AGENT_SETUP_COPY.savedTitle} ${reason.message}`);
      wasWritten();
      leaveGuard.release();
      router.navigate(agentEditPath(savedId));
      return true;
    }
    fillFrom(saved);
    wasWritten();
    savedStillWaits = true;
    return true;
  }

  /** Builds the form of a saved agent again, from the file as it was just read. */
  function fillFrom(saved: AgentDetail): void {
    if (catalog.data === undefined || !isEditable(saved)) return;
    documents.take(saved);
    editor = AgentEditorState.edit(saved, catalog.data, modelContext(providers.data, policy.data));
  }

  // A page that is left stops waiting for its save, and sends none that waits for a document.
  onMount(() => () => {
    left = true;
    stopSaveClock();
  });

  const removal = createMutation(() => ({
    mutationFn: (hash: string) => deleteAgent(agentId ?? '', hash),
    onMutate: () => {
      failure = null;
      deleteError = undefined;
    },
    onSuccess: () => {
      confirmingDelete = false;
      wasWritten();
      leaveGuard.release();
      router.navigate('/agents');
    },
    onError: (error) => {
      const fault = agentFaultOf(error);
      if (fault.kind === 'rejected' || fault.kind === 'other') {
        deleteError = fault.message;
        return;
      }
      confirmingDelete = false;
      failWith(fault, copy.deleteFailed);
    },
  }));

  /** The document on its way in, shown as an arriving row until it lands or is cancelled (row 43b). */
  let arrivingReference = $state<File | null>(null);
  let uploadAbort: AbortController | null = null;

  function addReference(file: File): void {
    uploadAbort?.abort();
    uploadAbort = new AbortController();
    arrivingReference = file;
    documentFailure = null;
    arrival = upload(file, uploadAbort.signal);
  }

  /** Uploads `file`, and answers whether a save may follow ({@link arrival}). */
  async function upload(file: File, signal: AbortSignal): Promise<boolean> {
    try {
      await referenceUpload.mutateAsync({ file, signal });
      return true;
    } catch {
      return signal.aborted;
    } finally {
      // A newer upload holds its own.
      if (uploadAbort === null || uploadAbort.signal === signal) arrival = undefined;
    }
  }

  /** Stops the upload: the request is aborted and no document is added. */
  function cancelReferenceUpload(): void {
    uploadAbort?.abort();
    arrivingReference = null;
  }

  const referenceUpload = createMutation(() => ({
    mutationFn: async ({ file, signal }: { file: File; signal: AbortSignal }) => {
      const subject = editor;
      const savedAgentId = subject?.identifier;
      const expectedHash = subject?.hash;
      if (subject?.mode !== 'edit' || savedAgentId === undefined || expectedHash == null) {
        throw new Error('This agent must be saved before adding a document.');
      }
      if (file.name.toLowerCase().endsWith('.pdf'))
        throw new Error('PDF files cannot be reference documents.');
      if (file.size > 64 * 1024) {
        throw new Error('A reference document may be at most 65536 bytes.');
      }
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error('A reference document must be valid UTF-8 text.');
      }
      const result = await addAgentReference(savedAgentId, expectedHash, file.name, content, {
        signal,
      });
      return { subject, result, content };
    },
    onSuccess: async ({ subject, result, content }, variables) => {
      // A document whose upload was cancelled is not added, even if the write had already landed.
      if (variables.signal.aborted) return;
      // The saved row takes the arriving one's place in one update, before the agent is read again:
      // the document is listed once at every moment.
      arrivingReference = null;
      if (editor === subject) {
        subject.addReference(result.path, result.hash);
        await takeUpAdded(subject.identifier, result.path, content);
      }
      wasWritten();
    },
    onSettled: (_data, _error, variables) => {
      // A newer upload replaced this one's controller; only the settling upload clears the row.
      if (uploadAbort?.signal === variables.signal) {
        arrivingReference = null;
        uploadAbort = null;
      }
    },
    onError: (error, variables) => {
      // A cancel is the person's own choice, not a failure.
      if (variables.signal.aborted) return;
      const { name } = variables.file;
      const notAdded = copy.edit.references.addFailed(name);
      const reason = error instanceof Error ? error.message : String(error);
      documentFailure = {
        title: waitsForDocument ? copy.saveFailed : notAdded,
        message: waitsForDocument ? `${notAdded}. ${reason}` : reason,
        name,
        heldSave: waitsForDocument,
      };
    },
  }));

  /** Stages a syntactically valid saved ID. Nothing is persisted until the ordinary Save. */
  function stageRename(): void {
    const candidate = renameTo.trim();
    if (candidate === RESERVED_IDENTIFIER) {
      renameError = copy.identifierReserved;
      return;
    }
    if (
      candidate === '' ||
      candidate.length > AGENT_IDENTIFIER_MAX_LENGTH ||
      !AGENT_IDENTIFIER_PATTERN.test(candidate)
    ) {
      renameError = copy.identifierInvalid;
      return;
    }
    if (!renameCanStage) return;
    stagedIdentifier = candidate === editor?.identifier ? null : candidate;
    renameError = undefined;
    confirmingRename = false;
  }

  /**
   * A save is in flight and the page is still waiting for it, or it waits for a document on its way
   * in: Save shows its loading state.
   */
  const saving = $derived(waitsForDocument || (save.isPending && !timedOut));
  const busy = $derived(saving || removal.isPending || referenceUpload.isPending);

  /**
   * The line under the heading of a saved agent (rows 41q, 43k): what a save makes, and, while one
   * is in flight, the version it makes.
   */
  const editSubtitle = $derived(
    saving && latestVersion !== undefined
      ? copy.edit.subtitleSaving(latestVersion.revision + 1)
      : copy.edit.subtitle,
  );

  /** Moves focus to the field with `fieldId`, once the messages a submit shows are on the page. */
  async function focusField(fieldId: string): Promise<void> {
    await tick();
    document.getElementById(fieldId)?.focus();
  }

  /**
   * Save and ⌘Enter (W35): a submit while a save is in flight is ignored. Otherwise the fields that
   * stop a save say why, focus goes to the first of them, and nothing is sent until they are fixed;
   * a model the Bureau will refuse is sent all the same, so its reason shows, and its field is
   * focused (row 43s).
   */
  function submit(): void {
    if (editor === undefined || saving || removal.isPending) return;
    const needsModels = editor.codex && editor.mode === 'create' && editor.keptPayer === undefined;
    if (needsModels && !codex.data?.models.length) return;
    editor.attempt();
    const problem = editor.firstProblem;
    if (editor.canSave) {
      if (arrival === undefined) save.mutate(editor);
      else void saveAfter(arrival, editor);
    }
    if (problem !== undefined) void focusField(problem);
  }

  /**
   * Saves `form` once the document on its way in is there. One that could not be added says so, and
   * nothing is saved: the form keeps what was changed, for the person to add it again or save
   * without it.
   */
  async function saveAfter(document: Promise<boolean>, form: AgentEditorState): Promise<void> {
    failure = null;
    refusedSave = null;
    waitsForDocument = true;
    const follows = await document;
    waitsForDocument = false;
    if (follows && !left) save.mutate(form);
  }

  // ⌘Enter submits from anywhere on the page, a field included (`lib/shortcuts.ts`).
  onMount(() =>
    shortcuts.register({
      keys: ['Enter'],
      modifier: 'mod',
      label: copy.saveAction,
      group: copy.shortcutGroup,
      scope: { route: agentId === undefined ? '/agents/new' : '/agents/:agent/edit' },
      handler: () => submit(),
    }),
  );

  function confirmDelete(): void {
    if (currentHash !== null) removal.mutate(currentHash);
  }

  function cancel(): void {
    router.navigate(
      agentId !== undefined
        ? agentPath(agentId)
        : copiedFrom !== null
          ? agentPath(copiedFrom)
          : '/agents',
    );
  }

  /** Reads the file again and fills the form from it, which discards whatever was typed. */
  async function reload(): Promise<void> {
    const [catalogResult, detailResult, providersResult, policyResult] = await Promise.all([
      catalog.refetch(),
      detail.refetch(),
      providers.refetch(),
      policy.refetch(),
    ]);
    if (detailResult.isError) {
      failWith(agentFaultOf(detailResult.error), copy.loadFailed.title);
      return;
    }
    stale = false;
    failure = null;
    documentFailure = null;
    refusedSave = null;
    savedStillWaits = false;
    const catalogData = catalogResult.data;
    const detailData = detailResult.data;
    if (catalogData === undefined || detailData === undefined) return;
    documents.take(detailData);
    // A catalog that has lost its last model still lets a saved agent expose its Try panel; the
    // panel's shared blocked composer explains how to connect a provider.
    const context = modelContext(providersResult.data, policyResult.data);
    editor =
      (hasAvailableModel(catalogData) || agentId !== undefined) && isEditable(detailData)
        ? AgentEditorState.edit(detailData, catalogData, context)
        : undefined;
  }

  const condition = $derived.by(() => {
    if (stale) return 'stale';
    if (setupNeeded !== undefined) return 'needs-setup';
    if (invalidAgent !== undefined) return 'invalid';
    return 'ready';
  });

  /**
   * The page's own read of the agent, or its Retry, answered that there is no such agent: it was
   * deleted after the frame looked. That is the frame's not-found state, not a server that did not
   * answer, so the frame is asked to look again instead.
   */
  const detailGone = $derived(
    agentId !== undefined && detail.isError && agentFaultOf(detail.error).kind === 'not-found',
  );
  /**
   * The frame looked again after the page's read found nothing, and still shows the page: the file
   * was there again (deleted and written back between the two reads). The page's own read is then
   * what failed, so it says so, with Retry, rather than waiting on a frame that will not change.
   */
  let frameStillFindsIt = $state(false);
  $effect(() => {
    // Read for each answer of the page's read, so a Retry that finds nothing asks the frame again.
    void detail.errorUpdatedAt;
    frameStillFindsIt = false;
    if (!detailGone) return;
    void queryClient
      .invalidateQueries({ queryKey: queryKeys.view('agent-editor', agentId ?? null) })
      .then(() => {
        // A frame that found nothing has replaced this page with its not-found state by now.
        frameStillFindsIt = true;
        return undefined;
      });
  });

  // A new agent's form is built without its catalog when that fails (row 42v), so only the other
  // pages count a failed catalog as a page that could not be loaded.
  const loadFailed = $derived(
    (catalog.isError && !freshAgent) ||
      (agentId !== undefined && detail.isError && (!detailGone || frameStillFindsIt)),
  );
  /** The agent to copy could not be read, or is a file with nothing to copy. */
  const copyFailed = $derived(
    copiedFrom !== null &&
      !loadFailed &&
      (source.isError || (source.data !== undefined && copySeedOf(source.data) === null)),
  );
  /** The Bureau answered and offers no model, so no agent could be saved. */
  const noProvider = $derived(
    !loadFailed &&
      !copyFailed &&
      invalidAgent === undefined &&
      agentId === undefined &&
      editor?.codex !== true &&
      catalog.data !== undefined &&
      !hasAvailableModel(catalog.data) &&
      // A copy says so only once its source is read, which may bring a Worker.
      (copiedFrom === null || (source.data !== undefined && !bringsWorker(source.data))),
  );
  const loading = $derived(
    !loadFailed && !copyFailed && !noProvider && editor === undefined && invalidAgent === undefined,
  );

  /**
   * The header holds the delete only for a file the form cannot show, and only once the page knows
   * that is the state it is in: not while the catalog is still being read, and not when it failed.
   */
  const deleteInHeader = $derived(
    currentHash !== null &&
      editor === undefined &&
      !loadFailed &&
      (invalidAgent !== undefined || noProvider),
  );

  /** Reads the catalog and the host's paths again, so a provider added since shows its models. */
  function reloadProviders(): void {
    void catalog.refetch();
    void hostPaths.refetch();
  }
</script>

{#snippet hostWords(message: string)}
  {#each codeParts(message) as part, index (index)}{#if part.code}<code>{part.text}</code
      >{:else}{part.text}{/if}{/each}
{/snippet}

{#snippet runtimePicker()}
  {#if codexOffered && editor !== undefined}
    {@const form = editor}
    <div class="weft-agent-editor__runtime">
      <span aria-hidden="true">Runs on</span>
      <SegmentedControl
        id="agent-runtime"
        label="Runs on"
        // hidden-label-allowed: the same visible label sits beside the runtime selector.
        labelVisible={false}
        size="sm"
        value={form.codex ? 'codex' : 'interborough'}
        onValueChange={(value) => (form.codex = value === 'codex')}
        description={form.codex
          ? 'Codex runs commands and changes files on this computer, and asks before it does.'
          : undefined}
        disabled={saving}
      >
        <Segment value="interborough">Interborough</Segment>
        <Segment value="codex">Codex</Segment>
      </SegmentedControl>
    </div>
  {/if}
{/snippet}

{#snippet subtitle()}
  {#if agentId === undefined}
    <span data-testid="agent-new-subtitle"
      >{noProvider ? copy.newAgent.subtitleNoProvider : newAgentSubtitle}</span
    >
  {:else}
    <span data-testid="agent-edit-subtitle">{editSubtitle}</span>
  {/if}
{/snippet}

<div class="weft-agent-editor" data-editor={condition}>
  <!-- An agent with no form to save says nothing of what a save makes. -->
  <PageHeader
    title={heading}
    headingLevel={1}
    {...agentId !== undefined && (loadFailed || invalidAgent !== undefined)
      ? {}
      : { description: subtitle }}
  >
    {#snippet actions()}
      {#if editor !== undefined}
        <!-- Below 1024px Try it is this button beside the title, opening the sheet (rows 43t, 44a). -->
        {#if tryPlacement !== 'beside'}
          <Button variant="secondary" onclick={() => (trying = true)} label={copy.try.action} />
        {/if}
      {:else if noProvider && !phoneScreen.current}
        <!-- Nothing to save without a model, so Save is not here; Cancel stays (row 42a). On a phone
             it sits beside the state's own action instead of alone under the description. -->
        <Button variant="secondary" onclick={cancel} label={copy.cancelAction} />
      {/if}
      <!-- With the form on screen, its footer holds the delete; a file the form cannot show keeps it here. -->
      {#if deleteInHeader}
        <Button
          data-changes
          variant="danger"
          disabled={busy}
          onclick={() => {
            deleteError = undefined;
            confirmingDelete = true;
          }}
          label={copy.deleteAction}
        />
      {/if}
    {/snippet}
  </PageHeader>

  <!-- Drawn once the host has answered, so the line is not replaced when its tooltip arrives. -->
  {#if filePath !== '' && !hostPaths.isPending}
    <!-- The path relative to the home, which is where a person looks; the full one is in the tooltip (row 41r). -->
    <p class="weft-agent-editor__path">
      <span>{hostPaths.data?.mode === 'remote' ? copy.remote.fileLabel : copy.fileLabel}</span>
      {#if hostPaths.data === undefined}
        <CodeLocation
          class="weft-code-location"
          file={relativePath}
          data-testid="agent-file-path"
        />
      {:else}
        <!-- Focusable, so the full path is reachable from the keyboard as well as by hovering. -->
        <Tooltip text={filePath}>
          <CodeLocation
            class="weft-code-location"
            file={relativePath}
            tabindex={0}
            data-testid="agent-file-path"
          />
        </Tooltip>
      {/if}
      <CopyButton
        value={filePath}
        label={copy.newAgent.copyFilePath}
        copiedLabel={copy.newAgent.copiedFilePath}
      />
    </p>
  {/if}

  {#if stale}
    <Alert variant="warning">
      <p class="weft-agent-editor__alert-title">{copy.stale.title}</p>
      <p class="weft-agent-editor__alert-body">{copy.stale.description}</p>
      <Button variant="secondary" onclick={() => void reload()} label={copy.stale.action} />
    </Alert>
  {/if}

  <!-- Above the form, so above the Name field: what typed is still in the form below (row 42w). -->
  {#if failure !== null}
    <Alert
      variant="danger"
      dismissible
      onDismiss={() => {
        failure = null;
        refusedSave = null;
      }}
    >
      <p class="weft-agent-editor__alert-title">{failure.title}</p>
      <p class="weft-agent-editor__alert-body">{failure.message}</p>
    </Alert>
  {/if}

  <!-- No answer in time: never "saved", and nothing typed is lost (row 14x). -->
  {#if timedOut}
    <Alert variant="warning" data-testid="agent-save-timed-out">
      <p class="weft-agent-editor__alert-body">{copy.newAgent.timedOut}</p>
      {#snippet actions()}
        <Button variant="secondary" data-changes onclick={submit} label={copy.newAgent.tryAgain} />
        <Button variant="ghost" onclick={cancel} label={copy.cancelAction} />
      {/snippet}
    </Alert>
  {/if}

  {#if loadFailed}
    <Alert variant="danger">
      <p class="weft-agent-editor__alert-title">{copy.loadFailed.title}</p>
      <p class="weft-agent-editor__alert-body">{copy.loadFailed.description}</p>
      <Button
        variant="secondary"
        onclick={() => {
          void catalog.refetch();
          void detail.refetch();
        }}>{RETRY_LABEL}</Button
      >
    </Alert>
  {:else if copyFailed}
    <Alert variant="danger">
      <p class="weft-agent-editor__alert-title">{copy.copy.sourceFailed.title}</p>
      <p class="weft-agent-editor__alert-body">{copy.copy.sourceFailed.description}</p>
      <Button variant="secondary" onclick={() => void source.refetch()}>{RETRY_LABEL}</Button>
    </Alert>
  {:else if refusedHere !== undefined}
    <!-- Nothing is wrong with the file and reloading changes nothing, so the reason stands alone. -->
    <Alert variant="info" data-testid="agent-unavailable-here">
      <p class="weft-agent-editor__alert-title">{copy.unavailableHereTitle}</p>
      <p class="weft-agent-editor__alert-body">{refusedHere}</p>
    </Alert>
  {:else if setupNeeded !== undefined}
    <AgentEditorCodexSetup message={setupNeeded} />
    {#if invalidAgent?.definition?.codex?.billing !== undefined}
      <!-- The setting behind the sentence above, for whoever edits the file. -->
      <p class="weft-agent-editor__payer" data-testid="agent-payer">
        <code>codex.billing: {invalidAgent.definition.codex.billing}</code>
      </p>
    {/if}
  {:else if invalidAgent !== undefined}
    <Alert variant="danger">
      <p class="weft-agent-editor__alert-title">{copy.invalid.title}</p>
      <p class="weft-agent-editor__alert-body">
        {invalidAgent.problem?.code === 'unknown-model'
          ? copy.invalid.unknownModel
          : copy.invalid.description}
      </p>
      {#if invalidAgent.problem !== null}
        <p class="weft-agent-editor__alert-body" data-testid="agent-problem">
          <code>{invalidAgent.problem.code}</code>
        </p>
        {#if invalidAgent.problem.issues === null && invalidAgent.problem.code === 'unknown-model'}
          <!-- Which model, and what is wrong with how it is written. Another code's message can name a
               path on the host (a file that can't be read), and stays in the host's log. -->
          <p class="weft-agent-editor__alert-body" data-testid="agent-problem-message">
            {@render hostWords(invalidAgent.problem.message)}
          </p>
        {/if}
        {#if invalidAgent.problem.issues !== null}
          <!-- What is wrong, in the host's words, then the key of the file it is wrong at. -->
          <ul class="weft-agent-editor__issues">
            {#each keyedByOccurrence(invalidAgent.problem.issues, (issue) => `${issue.path}:${issue.message}`) as { key, item: issue } (key)}
              <li>
                {@render hostWords(issue.message)}
                {#if issue.path !== ''}(<code>{issue.path}</code>){/if}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
      <Button variant="secondary" onclick={() => void reload()} label={copy.invalid.action} />
    </Alert>
  {:else if noProvider}
    {@render runtimePicker()}
    <AgentEditorNoProvider
      paths={hostPaths.data}
      onReload={reloadProviders}
      onCancel={phoneScreen.current ? cancel : undefined}
      reloading={catalog.isFetching || hostPaths.isFetching}
    />
  {:else if loading && agentId !== undefined}
    <AgentEditorLoading onCancel={cancel} />
  {:else if loading && freshAgent && catalog.isPending}
    <!-- The first thing a new agent needs is its model. Keep that named control in place while its
         catalog is read, rather than replacing it with a generic page skeleton (row 42u). -->
    <div class="weft-agent-editor__model-loading">
      <Combobox
        id="agent-model"
        label={copy.modelLabel}
        options={[]}
        presentation="picker"
        loading
        loadingLabel={MODEL_LOADING_LABEL}
        stillLoadingAfter={MODEL_STILL_LOADING_MILLISECONDS}
        onCancel={cancel}
      />
    </div>
  {:else if loading}
    <div role="status" aria-busy="true" aria-label={heading}>
      <Skeleton height="1.5rem" width="40%" />
      <Skeleton height="12rem" />
    </div>
  {:else if editor !== undefined}
    <AgentSetupNotice
      id={agentId ?? ''}
      {setup}
      {documents}
      saved={savedStillWaits}
      onSave={submit}
      {saving}
    />
    {#if copiedFrom !== null}
      {@const droppedBehaviors = source.data?.source === 'code' ? source.data.dropped : []}
      <p class="weft-agent-editor__copied" data-testid="agent-copied-from">
        {copy.copy.from(source.data?.name ?? copiedFrom)}
      </p>
      {#if droppedBehaviors.length > 0 || editor.droppedTools.length > 0}
        <Alert variant="warning">
          {#if droppedBehaviors.length > 0}
            <p class="weft-agent-editor__alert-body">
              {AGENT_PAGE_COPY.plugin.confirm.description}
            </p>
            <ul class="weft-agent-editor__issues" data-testid="agent-copy-dropped-behaviors">
              {#each keyedByOccurrence(droppedBehaviors, (behavior) => behavior) as { key, item: behavior } (key)}
                {@const words = droppedBehaviorWords(behavior)}
                <li>
                  <strong>{words.name}</strong>{#if words.effect !== null}{' '}{words.effect}{/if}
                </li>
              {/each}
            </ul>
          {/if}
          {#if editor.droppedTools.length > 0}
            <p class="weft-agent-editor__alert-body" data-testid="agent-copy-dropped">
              {copy.copy.droppedTools(editor.droppedTools)}
            </p>
          {/if}
        </Alert>
      {/if}
    {/if}
    <!-- At desktop width the form and Try it sit side by side; below it Try it is a sheet. -->
    <div class="weft-agent-editor__workspace" data-try={tryPlacement}>
      <div class="weft-agent-editor__form">
        {#key editor}
          <AgentEditorForm
            {editor}
            codex={codex.data}
            {payerNeeded}
            runtimePicker={codexOffered ? runtimePicker : undefined}
            {busy}
            {saving}
            {waitsForDocument}
            onSave={submit}
            onCancel={cancel}
            onDelete={() => {
              deleteError = undefined;
              confirmingDelete = true;
            }}
            onChangeId={() => {
              if (editor === undefined) return;
              renameTo = stagedIdentifier ?? editor.identifier;
              renameError = undefined;
              confirmingRename = true;
            }}
            pendingIdentifier={stagedIdentifier ?? undefined}
            retryingModels={catalog.isFetching}
            onRetryModels={() => void catalog.refetch()}
            savedRevision={setup?.kind === 'save' ? undefined : latestVersion?.revision}
            {savedName}
            referenceSizes={detail.data?.referenceSizes ?? null}
            uploadingReference={referenceUpload.isPending}
            {arrivingReference}
            onCancelReferenceUpload={cancelReferenceUpload}
            onAddReference={addReference}
            {documentFailure}
            onDismissDocumentFailure={() => (documentFailure = null)}
            {notSaved}
          />
        {/key}
      </div>
      <!-- One Try it in every placement, so its transcript outlives the sheet (rows 43z, 44b). -->
      <AgentTryDrawer
        {editor}
        bind:open={trying}
        placement={tryPlacement}
        providers={providers.data?.providers}
        payerMissing={payerNeeded !== undefined}
      />
    </div>
  {/if}
</div>

<AgentDeleteDialog
  bind:open={confirmingDelete}
  id={agentId ?? ''}
  name={savedName}
  busy={removal.isPending}
  error={deleteError}
  onConfirm={confirmDelete}
/>

<ConfirmDialog
  bind:open={confirmingRename}
  title={copy.edit.changeIdTitle(savedName)}
  description={copy.edit.changeIdDescription}
  confirmLabel={copy.edit.changeIdAction}
  confirmEnabled={renameCanStage}
  closeOnConfirm={false}
  onConfirm={stageRename}
>
  {#snippet options()}
    <Input
      id="agent-new-identifier"
      label={copy.edit.newIdLabel}
      description={copy.newAgent.identifierHint}
      variant="code"
      required
      {...renameError === undefined ? {} : { error: renameError }}
      bind:value={renameTo}
    />
    <p data-testid="agent-rename-impact">{renameImpactDescription}</p>
    {#if renameIsBlocked}
      <p>{copy.edit.renameImpact.blocked}</p>
      <ul data-testid="agent-rename-blocked">
        {#each renameImpact.data?.blocked ?? [] as blocked (blocked.code)}
          <li>{blocked.message}</li>
        {/each}
      </ul>
    {/if}
  {/snippet}
</ConfirmDialog>

<!-- Asked before a form that differs from what was saved is left (rows 42o, 42p). -->
<ConfirmDialog
  bind:open={leaveGuard.asking}
  title={copy.newAgent.leave.title}
  description={copy.newAgent.leave.description(editor?.changedParts ?? [])}
  confirmLabel={copy.newAgent.leave.discard}
  cancelLabel={copy.newAgent.leave.keep}
  destructive
  onConfirm={() => leaveGuard.leave()}
/>

<style>
  .weft-agent-editor__runtime {
    display: flex;
    align-items: baseline;
    gap: var(--cinder-space-2) var(--cinder-space-3);
    flex-wrap: wrap;
  }

  .weft-agent-editor__runtime > span {
    font-weight: var(--cinder-font-medium);
  }

  .weft-agent-editor {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }

  /*
   * Beside the form at desktop width, Try it takes what the form's reading width leaves (row 41n,
   * S35) and stays in view while the form scrolls.
   */
  .weft-agent-editor__workspace[data-try='beside'] {
    display: grid;
    /* The share caps the panel's minimum, which grows with the text and would leave the form no room. */
    grid-template-columns: minmax(0, 48rem) minmax(min(20rem, 45%), 1fr);
    gap: var(--cinder-space-6);
    align-items: start;
  }

  .weft-agent-editor__workspace[data-try='beside'] > :global(.weft-agent-try-panel) {
    position: sticky;
    inset-block-start: 0;
  }

  .weft-agent-editor__form {
    min-inline-size: 0;
  }

  /* The loading control keeps the same reading width as the settled form (row 42u). */
  .weft-agent-editor__model-loading {
    max-inline-size: 48rem;
  }

  .weft-agent-editor__path {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: baseline;
    margin: 0;
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-subtle);
    overflow-wrap: anywhere;
  }

  .weft-agent-editor__payer {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    overflow-wrap: anywhere;
  }

  .weft-agent-editor__copied {
    margin: 0;
    color: var(--cinder-text-muted);
  }

  .weft-agent-editor__alert-title {
    margin: 0;
    font-weight: 600;
  }

  .weft-agent-editor__alert-body {
    margin: 4px 0 8px;
  }

  .weft-agent-editor__issues {
    margin: 0 0 8px;
    padding-inline-start: var(--cinder-space-6);
  }
</style>
