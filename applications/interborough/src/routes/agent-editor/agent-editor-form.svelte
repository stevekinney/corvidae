<script lang="ts">
  /**
   * The fields of the agent editor, in titled sections. A new agent's form has Identity (name,
   * identifier, description), Model (the model and its default effort), Instructions and Tools (a
   * table with one Asks select per tool, `agent-editor-tools.svelte`, chosen from a drawer,
   * `agent-editor-tool-picker.svelte`). The column is capped at Cinder's reading width, so the
   * fields do not stretch across a wide window (S35).
   *
   * A saved agent's form owns identity and instructions only (rows 41s to 41w): Name (required),
   * its identifier as one small monospaced line with a Change action that stages a replacement until
   * Save, Description, the Model as read-only text that
   * points to the Settings tab (`agent-editor-saved-model.svelte`), Instructions, the reference
   * documents the file reads (each with a remove button that takes effect with the next save),
   * and two read-only lines that point to the Access tab: the tools, and the guardrails with the
   * spend limit. The Access tab is where those are set (S31), each change there saving a version of
   * its own. A demoted block at the foot holds the delete (row 41x).
   *
   * A sticky bar at the foot holds what acts on the agent as a whole: the A2A switch, the save's
   * status ("Saving…" while it is in flight, rows 43j and 14w; "Not saved yet" on a new agent
   * and on a changed one, rows 43w and 44b; that nothing was saved and why, after a save that was not
   * made; "Saved, Version 4" with a green check only while the form holds what is saved, row 41y),
   * and Cancel then Save (row 42n). Save stays enabled whatever the form holds (W35): a submit marks
   * the fields that stop it, and the page focuses the first. While a save is in flight Save is in
   * Cinder's loading state, which ignores a second press, Cancel stays available, and the text
   * fields are read-only until the server answers (row 43k). ⌘Enter submits the form from the
   * page. `card` has no field here; the state carries it through a save unchanged
   * (`agent-editor-state.svelte.ts`).
   *
   * A new agent's identifier is set from its name and shown once, small and monospaced, with a
   * Change that turns it into a field with a Reset back to the name's (rows 41e, 42x).
   *
   * The form owns no requests. The page that renders it sends a save, rename or delete, and says
   * whether one is in flight. The page does not render the form for a catalog with no model
   * (`agent-editor-no-provider.svelte`). The model is chosen in `agent-editor-model-field.svelte`,
   * and its default effort in `agent-editor-effort-field.svelte`.
   */
  import {
    Alert,
    Button,
    EmptyState,
    FileUpload,
    FormActions,
    FormSection,
    Input,
    Progress,
    Select,
    Toggle,
    type FileUploadEntry,
  } from '@lostgradient/cinder';
  import { MarkdownEditor } from '@lostgradient/editor';
  import { Check, CircleAlert, X } from '@lucide/svelte';
  import { createQuery } from '@tanstack/svelte-query';
  import { tick, type Snippet } from 'svelte';

  import { AGENT_EDITOR_COPY } from '~/src/application/copy/agents.ts';
  import { agentTabPath } from '~/src/lib/agent-paths.ts';
  import { listGuardrails } from '~/src/lib/bureau-guardrails.ts';
  import type { CodexModelChoices } from '~/src/lib/host-codex.ts';
  import { keyedByOccurrence } from '~/src/lib/list-keys.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { referenceSizeText } from '~/src/routes/agents/agent-presentation.ts';
  import { modelDisplayName } from '~/src/routes/settings/models/format-model.ts';
  import AgentEditorCodexSetup from './agent-editor-codex-setup.svelte';
  import { AGENT_EDITOR_FORM_ID } from './agent-editor-form-id.ts';
  import type { AgentEditorState } from './agent-editor-state.svelte.ts';
  import AgentEditorEffortField from './agent-editor-effort-field.svelte';
  import AgentEditorModelField from './agent-editor-model-field.svelte';
  import AgentEditorSavedModel from './agent-editor-saved-model.svelte';
  import AgentEditorToolPicker from './agent-editor-tool-picker.svelte';
  import AgentEditorTools from './agent-editor-tools.svelte';

  interface Props {
    editor: AgentEditorState;
    codex?: CodexModelChoices | undefined;
    /** What Codex needs before a copy that keeps its payer can run, in the host's words (COR-3265). */
    payerNeeded?: string | undefined;
    runtimePicker?: Snippet | undefined;
    /** A save or a delete is in flight. */
    busy: boolean;
    /** A save is in flight and has not timed out: Save shows its loading state. */
    saving?: boolean;
    /** The save waits for the document on its way in, which its status says. */
    waitsForDocument?: boolean;
    /** Submits the form. Save and ⌘Enter both call it; the page decides whether to send. */
    onSave: () => void;
    onCancel: () => void;
    /** Asks to delete the agent. Only an agent that exists has the control. */
    onDelete: () => void;
    /** Opens the confirmation that stages a saved identifier change. */
    onChangeId: () => void;
    /** The confirmed replacement ID that applies only when Save succeeds. */
    pendingIdentifier?: string | undefined;
    /** The catalog is being read again after the model field's Try again (row 42v). */
    retryingModels?: boolean;
    /** Reads the catalog again, from the model field's Try again (row 42v). */
    onRetryModels?: (() => void) | undefined;
    /** The version a saved agent is at, for the sticky bar's "Saved, Version 4" (row 41y). */
    savedRevision?: number | undefined;
    /** The agent's name as its file says it now, for the delete block (row 41x). */
    savedName?: string;
    /** The size in bytes of each reference document, as the Bureau reports them (row 41t). */
    referenceSizes?: readonly { readonly path: string; readonly size: number }[] | null;
    /** Uploads one document into the saved agent's reserved reference directory. */
    onAddReference?: ((file: File) => void) | undefined;
    uploadingReference?: boolean;
    /** The document being uploaded, shown as an arriving row after the saved ones (row 43b). */
    arrivingReference?: File | null;
    /** Stops the upload that is arriving. */
    onCancelReferenceUpload?: (() => void) | undefined;
    /** Why the last document could not be added, said where it would stand; the bar leads there from a held save. */
    documentFailure?: {
      readonly title: string;
      readonly message: string;
      readonly heldSave: boolean;
    } | null;
    onDismissDocumentFailure?: (() => void) | undefined;
    /** Why the last save was not made, which the bar says until it is. */
    notSaved?: string | undefined;
  }

  let {
    editor,
    codex,
    payerNeeded,
    runtimePicker,
    busy,
    saving = false,
    waitsForDocument = false,
    onSave,
    onCancel,
    onDelete,
    onChangeId,
    pendingIdentifier,
    retryingModels = false,
    onRetryModels,
    savedRevision,
    savedName = '',
    referenceSizes = null,
    onAddReference,
    uploadingReference = false,
    arrivingReference = null,
    onCancelReferenceUpload,
    documentFailure = null,
    onDismissDocumentFailure,
    notSaved,
  }: Props = $props();

  const copy = AGENT_EDITOR_COPY;
  const newCopy = AGENT_EDITOR_COPY.newAgent;
  let pickerOpen = $state(false);

  const creating = $derived(editor.mode === 'create');
  // A copy that keeps its payer is saved as it is, so it never waits for Codex to list models.
  const codexLocked = $derived(
    creating && editor.codex && editor.keptPayer === undefined && (codex?.models.length ?? 0) === 0,
  );
  /** Who pays for the Codex agent: whom its file names, else whichever account Codex uses now. */
  const codexPayer = $derived.by(() => {
    if (editor.codexPayer !== undefined) return editor.codexPayer;
    if (codex?.billing === undefined) return undefined;
    return codex.billing === 'plan-token' ? 'plan' : 'api-key';
  });
  const payerNames = copy.codexPayer.names;
  const codexModelOptions = $derived.by(() => {
    const listed = (codex?.models ?? []).map((model) => ({
      value: model.id,
      label: model.displayName,
    }));
    const kept = editor.keptCodexModel;
    if (kept === undefined || listed.some((option) => option.value === kept)) return listed;
    return [{ value: kept, label: modelDisplayName(kept) }, ...listed];
  });
  const codexSetupReason = 'Install Codex and add a credential before you save a Codex agent.';
  const errors = $derived(editor.shownErrors);
  const accessPath = $derived(agentTabPath(editor.identifier, 'access'));
  const installedGuardrails = createQuery(
    () => ({
      queryKey: queryKeys.guardrails.list(),
      queryFn: ({ signal }) => listGuardrails({ signal }),
      retry: false,
      enabled: !creating,
    }),
    undefined,
  );
  let referencesSection = $state<HTMLElement | undefined>(undefined);
  // The page owns accepted uploads and shows them as saved references. Keep only FileUpload's local
  // rejection alerts, so it never renders a second, permanently pending row beside the real one.
  let referenceUploadEntries = $state<FileUploadEntry[]>([]);

  // The Instructions tab links here after the editor has mounted. A query survives the app router
  // (which does not own hash fragments) and keeps this navigable on a reload.
  $effect(() => {
    if (router.search.get('section') !== 'references' || referencesSection === undefined) return;
    void tick().then(() => {
      referencesSection?.scrollIntoView({ block: 'start' });
      referencesSection?.focus();
      return undefined;
    });
  });

  let documentAlert = $state<HTMLElement | undefined>();

  /** Brings a person from the bar to why the document could not be added. */
  function showDocumentFailure(): void {
    documentAlert?.scrollIntoView?.({ block: 'center' });
    documentAlert?.focus({ preventScroll: true });
  }

  /** The size of the reference document at `path` as its row says it, or `undefined` when the Bureau did not say. */
  function sizeOf(path: string): string | undefined {
    return referenceSizeText(referenceSizes?.find((entry) => entry.path === path)?.size);
  }

  /** The registry's readable name for a guardrail identifier. */
  function guardrailName(identifier: string): string {
    const name = identifier
      .slice(identifier.indexOf(':') + 1)
      .replaceAll(/[-_]+/g, ' ')
      .trim();
    return name === '' ? identifier : `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  }

  /** The spend limit as the guardrails line words it, or `null` when the form sets none. */
  const spendLimit = $derived(
    editor.spendPerRun.trim() === ''
      ? null
      : copy.edit.guardrails.spendPerRun(editor.spendPerRun.trim()),
  );

  /**
   * The Access tab's registry is the source of the person-facing guardrail name. An old file can
   * name a guardrail the current registry no longer offers, so retain that identifier verbatim.
   */
  const guardrailNames = $derived.by(() => {
    const names = new Map<string, string>();
    for (const guardrail of installedGuardrails.data ?? []) {
      if (guardrail.family === 'memory' || names.has(guardrail.id)) continue;
      names.set(guardrail.id, guardrailName(guardrail.id));
    }
    return editor.guardrailIds.map((id) => names.get(id) ?? id);
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!saving) onSave();
  }
</script>

<!-- `novalidate`: the form says what is missing at each field itself, so the browser's own bubble never stops a submit. -->
<form
  id={AGENT_EDITOR_FORM_ID}
  class="weft-agent-form"
  class:weft-agent-form--new={creating}
  aria-label={copy.formLabel}
  novalidate
  onsubmit={submit}
>
  <!-- New-agent identity fields share the desktop row, leaving the longer form sections readable in the first viewport. -->
  {#if creating && runtimePicker}
    {@render runtimePicker()}
    {#if payerNeeded !== undefined}
      <AgentEditorCodexSetup message={payerNeeded} copy />
    {:else if codexLocked}
      <Alert variant="warning" heading="Codex needs setup">
        {codexSetupReason}
        {#snippet actions()}
          <Button
            variant="secondary"
            size="sm"
            href={router.href('/settings/plugins?plugin=codex')}
          >
            Open plugin settings
          </Button>
        {/snippet}
      </Alert>
    {/if}
  {/if}
  <FormSection heading={copy.sections.identity} columns={creating ? 2 : 1}>
    <Input
      id="agent-name"
      label={copy.nameLabel}
      description={copy.nameDescription}
      required
      readonly={saving}
      error={errors.name}
      bind:value={editor.name}
    />

    {#if !creating}
      <!-- A saved agent's identifier is changed only by an explicit, staged rename. -->
      <p class="weft-agent-form__identifier" data-testid="agent-identifier">
        <span>{copy.edit.idLabel}</span>
        <code class="weft-agent-form__identifier-value">{editor.identifier}</code>
        <Button type="button" variant="ghost-accent" size="sm" disabled={busy} onclick={onChangeId}
          >{copy.edit.changeIdAction}</Button
        >
      </p>
      {#if pendingIdentifier !== undefined}
        <p class="weft-agent-form__identifier" data-testid="agent-pending-identifier">
          <span>{copy.edit.pendingIdLabel}</span>
          <code class="weft-agent-form__identifier-value">{pendingIdentifier}</code>
          <span>{copy.edit.pendingIdDescription}</span>
        </p>
      {/if}
    {:else if editor.identifierFollowsName}
      <p
        class="weft-agent-form__identifier weft-agent-form__identifier--beside-name"
        data-testid="agent-identifier"
      >
        {#if editor.identifier !== ''}
          <code class="weft-agent-form__identifier-value">{editor.identifier}</code
          >{newCopy.setFromName}
        {/if}
        <Button
          type="button"
          variant="ghost-accent"
          size="sm"
          onclick={() => editor.changeIdentifier()}>{newCopy.changeIdentifierLabel}</Button
        >
      </p>
    {:else}
      <Input
        id="agent-identifier"
        label={copy.identifierLabel}
        description={newCopy.identifierHint}
        variant="code"
        required
        readonly={saving}
        value={editor.identifier}
        onValueChange={(next) => (editor.identifier = next)}
        error={errors.identifier}
      >
        {#snippet descriptionAction()}
          {#if editor.suggestedIdentifier !== '' && editor.suggestedIdentifier !== editor.identifier}
            <Button
              type="button"
              variant="ghost-accent"
              size="sm"
              data-testid="agent-identifier-reset"
              onclick={() => editor.resetIdentifier()}
              >{newCopy.resetIdentifier(editor.suggestedIdentifier)}</Button
            >
          {/if}
        {/snippet}
      </Input>
    {/if}

    <div class="weft-agent-form__wide">
      <Input
        id="agent-description"
        label={copy.descriptionLabel}
        description={copy.descriptionDescription}
        readonly={saving}
        bind:value={editor.description}
      />
    </div>
  </FormSection>

  <!-- A new agent's model and default effort describe one choice and share the desktop row. -->
  <FormSection
    heading={!creating
      ? copy.sections.model
      : editor.codex
        ? copy.sections.modelAndPermissions
        : copy.sections.modelAndEffort}
    columns={creating ? 2 : 1}
  >
    {#if creating && editor.codex}
      <Select
        id="agent-model"
        label="Model"
        description={copy.codexPayer.models(payerNames[codexPayer ?? 'plan'])}
        placeholder="Choose a model"
        options={codexModelOptions}
        bind:value={editor.codexModel}
        error={errors.model}
        disabled={saving || codexLocked}
      />
      <Input
        id="agent-codex-folder"
        label="Working folder"
        description="Codex reads and changes files in this folder."
        variant="code"
        required
        bind:value={editor.codexFolder}
        oninput={() => (editor.codexFolderRejected = false)}
        error={editor.codexFolderError}
        readonly={saving}
      />
      <Select
        id="agent-codex-approvals"
        label="Asks before"
        description="Commands only: Codex changes files in its folder without asking. It still asks about files outside it, in .git, .codex, .agents or .aws, and when it can't tell which files change."
        options={[
          { value: 'commands-and-file-changes', label: 'Commands and file changes' },
          { value: 'commands-only', label: 'Commands only' },
        ]}
        value={editor.codexApproval}
        onValueChange={(value) => {
          if (value !== undefined) editor.codexApproval = value;
        }}
        disabled={saving}
      />
    {:else if creating}
      <AgentEditorModelField
        {editor}
        error={errors.model}
        loadFailed={editor.catalogMissing}
        retrying={retryingModels}
        onRetry={onRetryModels}
      />
      <AgentEditorEffortField {editor} />
    {:else}
      <AgentEditorSavedModel {editor} agentId={editor.identifier} />
      {#if editor.codex && codexPayer !== undefined}
        <p class="weft-agent-form__note" data-testid="agent-payer">
          {copy.codexPayer.saved(payerNames[codexPayer])}
        </p>
      {/if}
    {/if}
  </FormSection>

  <!-- A Markdown body: monospaced, with its word count beside the title (row 41i). -->
  <FormSection
    heading={copy.sections.instructions}
    meta={`${newCopy.instructionsFormat}, ${newCopy.wordCount(editor.instructionWords)}`}
    metaAlign="end"
    columns={1}
  >
    <MarkdownEditor
      id="agent-instructions"
      label={copy.instructionsLabel}
      aria-describedby="agent-instructions-description"
      mode="source"
      modeToggleVisible={false}
      toolbarEnabled={false}
      sourceHighlighting
      readonly={saving}
      bind:value={editor.instructions}
    />
    <p id="agent-instructions-description" class="weft-agent-form__note">
      {copy.instructionsDescription}
    </p>
  </FormSection>

  {#if !creating}
    <!-- Read with every chat. A document is taken off the list with the next save (row 41t). -->
    <div id="agent-reference-documents" tabindex="-1" bind:this={referencesSection}>
      <FormSection
        heading={copy.edit.references.heading}
        meta={copy.edit.references.note}
        columns={1}
      >
        {#if editor.referencesKept.length === 0 && arrivingReference === null}
          <p class="weft-agent-form__note" data-testid="agent-no-references">
            {copy.edit.references.none}
          </p>
        {:else}
          <ul class="weft-agent-form__references" data-testid="agent-references">
            {#each keyedByOccurrence(editor.referencesKept, (path) => path) as { key, item: path } (key)}
              {@const size = sizeOf(path)}
              <li class="weft-agent-form__reference">
                <code>{path}</code>
                {#if size !== undefined}<span class="weft-agent-form__note">{size}</span>{/if}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label={copy.edit.references.removeLabel(path)}
                  disabled={saving}
                  onclick={() => editor.removeReference(path)}
                >
                  <X size={14} aria-hidden="true" />
                </Button>
              </li>
            {/each}
            {#if arrivingReference !== null}
              <!-- One request with no byte progress, so the bar is indeterminate, never a made-up percentage. -->
              <li
                class="weft-agent-form__reference weft-agent-form__reference--arriving"
                data-testid="agent-reference-arriving"
              >
                <code>{arrivingReference.name}</code>
                <Progress
                  class="weft-agent-form__upload-progress"
                  size="xs"
                  ariaLabel={copy.edit.references.uploading(arrivingReference.name)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  label={copy.edit.references.cancelUpload}
                  onclick={() => onCancelReferenceUpload?.()}
                />
              </li>
            {/if}
          </ul>
        {/if}
        {#if documentFailure !== null}
          <div tabindex="-1" bind:this={documentAlert}>
            <Alert
              variant="danger"
              dismissible
              onDismiss={() => {
                // The focus stays at the documents, as the alert that may hold it goes.
                referencesSection?.focus({ preventScroll: true });
                onDismissDocumentFailure?.();
              }}
            >
              <p class="weft-agent-form__alert-title">{documentFailure.title}</p>
              <p class="weft-agent-form__alert-body">{documentFailure.message}</p>
            </Alert>
          </div>
        {/if}
        <FileUpload
          id="agent-reference-upload"
          variant="compact"
          accept="text/plain,text/markdown,.txt,.md"
          maxSize={64 * 1024}
          maxFiles={1}
          browseLabel={copy.edit.references.add}
          description="or drop files here, text or Markdown, up to 64 KB"
          disabled={saving || uploadingReference}
          files={referenceUploadEntries}
          onFilesAccepted={(files) => {
            const file = files[0];
            if (file !== undefined) onAddReference?.(file);
          }}
          onFilesChange={(entries) => {
            referenceUploadEntries = entries.filter((entry) => entry.rejectionReason !== undefined);
          }}
          rejectionMessage={({ path, reason }) =>
            reason === 'too-large'
              ? `${path} is too large; documents can be up to 64 KB. Nothing was added.`
              : reason === 'folder'
                ? `${path} is a folder. Nothing was added.`
                : `${path} must be text or Markdown. Nothing was added.`}
        />
      </FormSection>
    </div>
  {/if}

  {#if editor.codex}
    <p class="weft-agent-form__note">
      Codex brings its own tools, so there are none to choose here.
    </p>
  {:else if creating && !editor.catalogMissing && editor.toolChoices.length === 0}
    <!-- No tool to choose: the empty state alone, in no fieldset and under no "Tools" heading
    (owner report, 2026-11-19). -->
    <EmptyState kind="first-use" headingLevel={2} title={copy.noTools} />
  {:else if creating}
    <FormSection
      as="fieldset"
      heading={copy.sections.tools}
      {...editor.catalogMissing
        ? {}
        : { meta: newCopy.toolCount(editor.chosenTools.length, editor.toolChoices.length) }}
      columns={1}
    >
      {#if editor.catalogMissing}
        <p class="weft-agent-form__note" data-testid="agent-tools-waiting">
          {newCopy.toolsWaitOnModels}
        </p>
      {:else}
        <AgentEditorTools {editor} onAdd={() => (pickerOpen = true)} />
      {/if}
    </FormSection>
  {:else}
    <!-- Tools, guardrails and the spend limit are set on the Access tab (S31); here they are read (rows 41v, 41w). -->
    <FormSection heading={copy.sections.tools} columns={1}>
      <p class="weft-agent-form__note" data-testid="agent-tools-summary">
        {copy.edit.tools.count(editor.chosenTools.length)}
        {copy.edit.tools.changeLead}<a href={router.href(accessPath)}>{copy.edit.tools.accessTab}</a
        >{copy.edit.tools.changeTail}
      </p>
      <p class="weft-agent-form__note" data-testid="agent-guardrails-summary">
        {copy.edit.guardrails.summary(guardrailNames, spendLimit)}
        {copy.edit.guardrails.changeLead}<a href={router.href(accessPath)}
          >{copy.edit.guardrails.accessTab}</a
        >{copy.edit.guardrails.changeTail}
      </p>
    </FormSection>
  {/if}

  {#if !editor.codex}
    <!-- A new agent has three headings and a group of tools (S31), so its switch goes without one. -->
    <FormSection {...creating ? {} : { heading: copy.sections.availability }} columns={1}>
      <div class="weft-agent-form__a2a">
        <Toggle id="agent-a2a" label={copy.a2aLabel} bind:checked={editor.a2a} disabled={busy} />
        <p class="weft-agent-form__note">{copy.a2aDescription}</p>
      </div>
    </FormSection>
  {/if}

  {#if !creating}
    <!-- Demoted: the destructive action sits apart from Save (row 41x), and last, so no ordinary
    setting reads as part of it. -->
    <section class="weft-agent-form__danger" aria-labelledby="agent-delete-title">
      <div class="weft-agent-form__danger-text">
        <h2 id="agent-delete-title" class="weft-agent-form__danger-title">
          {copy.edit.deleteBlock.title}
        </h2>
        <p class="weft-agent-form__note">{copy.edit.deleteBlock.description(savedName)}</p>
      </div>
      <Button
        data-changes
        type="button"
        variant="danger"
        disabled={busy}
        onclick={onDelete}
        label={copy.deleteAction}
      />
    </section>
  {/if}

  <FormActions sticky class="weft-agent-form__footer">
    {#snippet summary()}
      <p class="weft-agent-form__status" role="status" data-testid="agent-save-status">
        {#if waitsForDocument}
          {copy.edit.references.saveWaits}
        {:else if saving}
          {newCopy.saving}
        {:else if creating}
          {copy.try.notSavedYet}
        {:else if notSaved !== undefined}
          <CircleAlert aria-hidden="true" size={14} color="var(--cinder-status-danger-text)" />
          <span>{notSaved}</span>
        {:else if pendingIdentifier !== undefined}
          {copy.edit.pendingSave(pendingIdentifier, savedRevision)}
        {:else if editor.changed}
          {copy.try.notSavedYet}
        {:else if savedRevision !== undefined}
          <Check aria-hidden="true" size={14} color="var(--cinder-status-success-text)" />
          {copy.edit.saved(savedRevision)}
        {/if}
      </p>
      {#if documentFailure?.heldSave === true && !saving}
        <Button
          type="button"
          variant="link"
          size="sm"
          label={copy.edit.notSaved.showDocument}
          onclick={showDocumentFailure}
        />
      {/if}
    {/snippet}
    {#snippet end()}
      <Button type="button" variant="ghost" onclick={onCancel} label={copy.cancelAction} />
      <Button
        data-changes
        type="submit"
        variant="primary"
        loading={saving}
        disabled={codexLocked}
        title={codexLocked ? codexSetupReason : undefined}
      >
        {creating ? copy.createAction : copy.saveAction}
      </Button>
    {/snippet}
  </FormActions>
</form>

<!-- A dialog inside the form would put its buttons in the form, so the picker sits beside it. -->
{#if creating && editor.toolChoices.length > 0}
  <AgentEditorToolPicker {editor} bind:open={pickerOpen} />
{/if}

<style>
  /* The fields keep to Cinder's reading width inside the full-width view (S35). */
  .weft-agent-form {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    max-inline-size: 48rem;
  }

  /* A new agent's fields and its Create button all show in a 1280 by 812 window, so its sections sit
     close there. A taller window has the room to set them apart. */
  .weft-agent-form--new {
    gap: var(--cinder-space-2);
  }

  @media (min-height: 56rem) {
    .weft-agent-form--new {
      gap: var(--cinder-space-6);
    }
  }

  .weft-agent-form__wide {
    grid-column: 1 / -1;
  }

  .weft-agent-form__note {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  /* The identifier the name sets, once, small and monospaced, with Change beside it (row 41e). */
  .weft-agent-form__identifier {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--cinder-space-3);
    align-items: baseline;
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }

  /* The button can start a line, alone or wrapped, so its words always start where the fields do. */
  .weft-agent-form__identifier > :global(button) {
    margin-inline-start: calc(-1 * var(--cinder-button-padding-x-sm));
  }

  /* Beside the Name field it drops past that field's label and centres on the box, so it reads as
     what the name becomes rather than as a second label. The width is FormSection's own switch to
     two columns; the drop is the label's line and the gap under it. */
  @container cinder-form-section (min-width: 40rem) {
    .weft-agent-form__identifier--beside-name {
      align-self: start;
      align-content: center;
      min-block-size: var(--cinder-control-height-md);
      margin-block-start: calc(
        var(--cinder-text-xs) * var(--cinder-leading-snug) + var(--cinder-space-1-5)
      );
    }
  }

  .weft-agent-form__references {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .weft-agent-form__reference {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-1) var(--cinder-space-3);
    align-items: center;
    font-size: var(--cinder-text-sm);
  }

  /* The arriving row's bar takes the room between the name and Cancel upload, and its own line on a phone. */
  .weft-agent-form__reference--arriving > :global(.weft-agent-form__upload-progress) {
    flex: 1 1 8rem;
    min-inline-size: 0;
  }

  /* The size and the remove button sit at the end of the row. */
  .weft-agent-form__reference > :global(button) {
    margin-inline-start: auto;
  }

  /*
   * The delete, apart from the fields and above the sticky bar: a hairline over a title and its
   * sentence with the button at the right, never a box inside the form (row 41x).
   */
  .weft-agent-form__danger {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-3) var(--cinder-space-4);
    align-items: center;
    justify-content: space-between;
    padding-block-start: var(--cinder-space-4);
    border-block-start: 1px solid var(--cinder-border);
  }

  .weft-agent-form__danger-text {
    display: flex;
    flex: 1 1 20rem;
    flex-direction: column;
    gap: var(--cinder-space-1);
    min-inline-size: 0;
  }

  .weft-agent-form__danger-title {
    margin: 0;
    font-size: var(--cinder-text-base);
    font-weight: 600;
  }

  .weft-agent-form__identifier-value {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-muted);
  }

  .weft-agent-form__a2a {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-1) var(--cinder-space-3);
    align-items: center;
  }

  @media (max-width: 40rem) {
    .weft-agent-form__a2a {
      flex-direction: column;
      align-items: flex-start;
    }
  }

  /* On a short screen the bar ends the form instead of covering its fields with the shell chrome. */
  @media (max-height: 480px) {
    :global(.weft-agent-form__footer) {
      position: static;
    }
  }

  .weft-agent-form__status {
    display: inline-flex;
    align-items: center;
    gap: var(--cinder-space-1);
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    overflow-wrap: anywhere;
  }

  .weft-agent-form__status :global(svg) {
    flex: none;
  }

  .weft-agent-form__alert-title,
  .weft-agent-form__alert-body {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .weft-agent-form__alert-title {
    font-weight: 600;
  }
</style>
