<script lang="ts">
  /**
   * The form New goal and Edit goal share (COR-2017, rows 68b to 68s): the heading, four fields in
   * the order the design draws them, and the footer's note and buttons. The pages around it
   * (`goal-create.svelte`, `goal-edit.svelte`) own the requests and say what is in flight.
   *
   * The fields are "What should the agent do?" (a prompt), "Check" (a statement that is true or
   * false of the result), "Agent", and "Attempt limit", with Agent and Attempt limit side by side.
   * The first three carry Cinder's required asterisk; the limit does not. Create goal and Save stay
   * live whatever the form holds, apart from one case: a model agent while no provider holds a key,
   * which says so in an alert above the first field and in the footer. A submit that finds a
   * problem says it at the field and in the footer, and the page focuses the field.
   *
   * While a create is in flight the fields are read-only and Cancel is off. A goal the Bureau made
   * but could not start a controller for locks the fields (a second submit would repeat the key) and
   * says so in an alert, with Close in place of Cancel.
   */
  import {
    Alert,
    Button,
    DescriptionList,
    FormActions,
    NumberInput,
    PageHeader,
    Select,
    Textarea,
  } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';

  import { GOALS_COPY } from '~/src/application/copy/goals.ts';
  import type { AgentSummary } from '~/src/lib/bureau-client.ts';
  import { agentLabel as agentName } from '~/src/lib/agent-label.ts';
  import type { GoalCreated } from '~/src/lib/bureau-goals.ts';
  import ContributedConfigurationForm from '~/src/lib/contributed-configuration-form.svelte';
  import { router } from '~/src/lib/router.svelte.ts';
  import type { GoalFormFailure } from './goal-form-failure.ts';
  import {
    GOAL_FIELD_IDS,
    MINIMUM_ATTEMPTS,
    needsProvider,
    type GoalFormState,
  } from './goal-form-state.svelte.ts';

  interface Props {
    form: GoalFormState;
    mode: 'create' | 'edit';
    /** The agents the Bureau lists, or `undefined` while they are read or when they could not be. */
    agents: readonly AgentSummary[] | undefined;
    /** The agent list could not be read. */
    agentsFailed: boolean;
    /** The list of checks could not be read. */
    checksFailed?: boolean;
    /** An optional recovery surface drawn directly below the Check field. */
    checkRecovery?: Snippet;
    /** Whether a provider holds a key, or `undefined` while that is not known. */
    providerConnected: boolean | undefined;
    /** The scripted agent the alert offers instead, when the catalog has one. */
    scripted: { readonly name: string; readonly label: string } | undefined;
    /** A request is in flight: the fields are read-only and Cancel is off. */
    busy: boolean;
    /** The goal is made and could not be started, so the fields and Create are done with. */
    notStarted?: GoalCreated | undefined;
    /** The last request failed, and what it says. */
    failure: GoalFormFailure | undefined;
    /** Where Cancel goes: the list for a new goal, the goal's page for an edit. */
    cancelPath: string;
    /** Submits the form. The page decides whether anything is sent. */
    onSubmit: () => void;
    /** Chooses an agent from the alert's "Use Assistant". */
    onUseAgent: (agentName: string) => void;
  }

  let {
    form,
    mode,
    agents,
    agentsFailed,
    checksFailed = false,
    checkRecovery,
    providerConnected,
    scripted,
    busy,
    notStarted,
    failure,
    cancelPath,
    onSubmit,
    onUseAgent,
  }: Props = $props();

  const copy = GOALS_COPY.form;
  /** An agent's name as a person says it, from the catalog's display name or its identifier. */
  const agentNameOf = (identifier: string): string => agentName(identifier, agents);
  const editing = $derived(mode === 'edit');
  const locked = $derived(notStarted !== undefined);
  const problems = $derived(form.shownProblems);
  /** The agent chosen, as the catalog lists it. */
  const chosen = $derived(agents?.find((agent) => agent.name === form.agentName));
  const agentLabel = $derived(agentNameOf(form.agentName));
  /** A model agent is chosen and no provider holds a key, so a goal cannot make attempts yet. Edit gates nothing: saving starts no attempt. */
  const gated = $derived(!editing && needsProvider(agents, form.agentName, providerConnected));

  const agentOptions = $derived([
    { value: '', label: copy.agentPlaceholder, disabled: true },
    ...(agents ?? []).map((agent) => ({ value: agent.name, label: agentNameOf(agent.name) })),
  ]);

  /** The check chosen, with the schema its settings are drawn from. */
  const choice = $derived(form.chosen);
  /** The checks the picker offers, each named in words with its version small beside it. */
  const checkOptions = $derived(
    form.choices.map((entry) => {
      const version =
        entry.listed || form.validators === undefined
          ? copy.checkVersion(entry.version)
          : copy.checkVersionNotInstalled(entry.version);
      return {
        value: entry.key,
        label: entry.label,
        suffix: version,
        triggerSuffix: version,
        // Grouped by where each comes from; the goal's own check that is not installed has no group.
        ...(entry.group === undefined ? {} : { group: entry.group }),
      };
    }),
  );

  /** The note beside the buttons, in the order of what matters most. */
  const note = $derived.by(() => {
    if (busy) return editing ? copy.edit.saving : copy.footer.creating;
    const first = form.firstProblem;
    if (form.attempted && first !== undefined) {
      return first === 'attempts'
        ? copy.footer.attempts
        : first === 'check'
          ? copy.footer.check
          : first === 'prompt'
            ? copy.footer.prompt
            : copy.agentPlaceholder;
    }
    if (editing) return copy.edit.footer;
    if (gated) return copy.footer.gated(scripted?.label ?? copy.agentPlaceholder);
    return chosen !== undefined && chosen.media === null
      ? copy.footer.scripted(agentLabel)
      : copy.footer.starts;
  });

  const cancelLabel = $derived(locked ? copy.closeAction : copy.cancelAction);

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    onSubmit();
  }

  function preventLeavingWhileSaving(event: MouseEvent): void {
    if (
      busy &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    )
      event.preventDefault();
  }
</script>

<section
  class="ib-goal-form"
  aria-label={editing ? copy.edit.title : copy.title}
  data-page={editing ? 'goal-edit' : 'goal-new'}
>
  <PageHeader
    title={editing ? copy.edit.title : copy.title}
    headingLevel={1}
    description={editing ? copy.edit.description : copy.description}
  />
  <!-- `novalidate`: the form says what is missing at each field itself, so the browser's own bubble never stops a submit. -->
  <form class="ib-goal-form__fields" aria-label={copy.fieldsLabel} novalidate onsubmit={submit}>
    {#if gated}
      <Alert variant="warning" data-testid="goal-needs-provider">
        {copy.needsProvider(agentLabel)}
        {#snippet actions()}
          <Button
            variant="ghost"
            size="sm"
            href={router.href(copy.connectProviderPath)}
            onclick={preventLeavingWhileSaving}
            label={copy.connectProvider}
          />
          {#if scripted !== undefined}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onclick={() => onUseAgent(scripted.name)}>{copy.useAgent(scripted.label)}</Button
            >
          {/if}
        {/snippet}
      </Alert>
    {/if}

    <Textarea
      id={GOAL_FIELD_IDS.prompt}
      label={copy.promptLabel}
      description={copy.promptDescription}
      rows={4}
      required={!form.keepsCurrentPrompt}
      placeholder={form.keepsCurrentPrompt
        ? copy.edit.promptPlaceholder(form.currentName)
        : undefined}
      error={problems.prompt ?? ''}
      disabled={locked}
      readonly={busy}
      bind:value={form.prompt}
    />
    <!-- The check is one the Bureau lists, with its version small beside the name. A check that
         takes a configuration draws its settings from the schema the Bureau gives, under the picker. -->
    <Select
      id={GOAL_FIELD_IDS.check}
      label={copy.checkLabel}
      description={checksFailed
        ? copy.checkUnavailableDescription
        : choice?.listed === false && form.validators !== undefined
          ? copy.checkUnlisted
          : copy.checkDescription}
      required
      presentation="listbox"
      placeholder={copy.checkPlaceholder}
      error={problems.check ?? ''}
      disabled={locked || form.validators === undefined}
      readonly={busy}
      options={checkOptions}
      bind:value={form.check}
    />
    {@render checkRecovery?.()}
    {#if choice !== undefined && choice.listed && choice.configuration !== null}
      <div class="ib-goal-form__settings" data-testid="goal-check-settings">
        <ContributedConfigurationForm
          kindId={choice.key}
          schema={choice.configuration}
          value={form.configuration}
          hosted
          size="md"
          disabled={locked || busy}
          issues={form.configurationIssues}
          noFieldsText={copy.checkConfigurationNone}
          unavailableText={copy.checkConfigurationUnavailable}
          onChange={(next) => (form.configuration = next)}
        />
      </div>
    {:else if (form.validators !== undefined || checksFailed) && form.storedSettings !== undefined}
      <!-- A check the Bureau no longer lists has no schema to draw a form from, so what the goal
           keeps of it is read, never edited, and never lost. -->
      <div class="ib-goal-form__stored" data-testid="goal-check-stored-settings">
        <DescriptionList items={[...form.storedSettings]} variant="fields" />
      </div>
    {/if}
    <div class="ib-goal-form__pair">
      <div class="ib-goal-form__agent">
        <Select
          id={GOAL_FIELD_IDS.agent}
          label={copy.agentLabel}
          description={editing
            ? copy.edit.agentLocked
            : agentsFailed
              ? copy.agentUnavailableDescription
              : copy.agentDescription}
          required
          error={problems.agent ?? ''}
          bind:value={form.agentName}
          disabled={locked || agents === undefined}
          readonly={busy}
          options={agentOptions}
        />
      </div>
      <div class="ib-goal-form__attempts">
        <NumberInput
          id={GOAL_FIELD_IDS.attempts}
          label={copy.maximumAttemptsLabel}
          description={copy.maximumAttemptsDescription}
          min={MINIMUM_ATTEMPTS}
          required
          error={problems.attempts ?? ''}
          disabled={locked}
          readonly={busy}
          bind:value={form.maximumAttempts}
        />
      </div>
    </div>

    {#if notStarted !== undefined}
      <Alert variant="warning" data-testid="goal-not-started">
        <p class="ib-goal-form__alert-title">{copy.startFailedTitle}</p>
        {#if notStarted.controller?.reason}
          <p class="ib-goal-form__alert-body">{notStarted.controller.reason}</p>
        {/if}
        <p class="ib-goal-form__alert-body">
          {copy.startFailedGoal(notStarted.goal.goalRunId)}
        </p>
      </Alert>
    {:else if failure !== undefined}
      <Alert variant="danger" data-testid="goal-fault" data-fault-code={failure.code}>
        <span class="ib-goal-form__alert-title">{failure.title}</span>
        {failure.message}
        {#snippet actions()}
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={busy}
            label={copy.tryAgain}
          />
        {/snippet}
      </Alert>
    {/if}

    <FormActions label={copy.fieldsLabel}>
      {#snippet summary()}<span data-testid="goal-form-note">{note}</span>{/snippet}
      {#snippet end()}
        <Button
          href={router.href(cancelPath)}
          variant="ghost"
          aria-disabled={busy ? 'true' : undefined}
          onclick={preventLeavingWhileSaving}>{cancelLabel}</Button
        >
        <Button
          data-changes
          type="submit"
          variant="primary"
          loading={busy}
          disabled={locked || gated}
        >
          {#if editing}
            {busy ? copy.edit.savingAction : copy.edit.saveAction}
          {:else}
            {busy ? copy.creatingAction : copy.createAction}
          {/if}
        </Button>
      {/snippet}
    </FormActions>
  </form>
</section>

<style>
  .ib-goal-form {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }

  /* The fields keep to Cinder's reading width inside the full-width view. */
  .ib-goal-form__fields {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    max-inline-size: 48rem;
  }

  /* Agent takes the room; Attempt limit keeps the width of a number beside it, and drops under it on a phone. */
  .ib-goal-form__pair {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-4);
    align-items: flex-start;
  }

  .ib-goal-form__agent {
    flex: 1 1 14rem;
    min-inline-size: 0;
  }

  /* The attempt limit's description is as wide as its text, up to a reading width, and a number is
     only ten characters wide. Its column is the width of that reading line, so the words sit inside
     the form beside the agent when there is room and under it when there is not. */
  .ib-goal-form__attempts {
    flex: 0 1 20rem;
    min-inline-size: 0;
  }

  /* The check's settings sit under its picker on the field edge, --cinder-space-3 under the
     picker's description: the form's gap is --cinder-space-4, so the settings take the difference back. */
  .ib-goal-form__settings {
    min-inline-size: 0;
    margin-block-start: calc(var(--cinder-space-3) - var(--cinder-space-4));
  }

  /* What an unlisted check still holds, read-only, in the same place as its settings would be. */
  .ib-goal-form__stored {
    min-inline-size: 0;
    margin-block-start: calc(var(--cinder-space-3) - var(--cinder-space-4));
  }

  .ib-goal-form__alert-title {
    margin: 0;
    font-weight: var(--cinder-font-semibold);
  }

  .ib-goal-form__alert-body {
    margin: var(--cinder-space-1) 0 0;
    overflow-wrap: anywhere;
  }
</style>
