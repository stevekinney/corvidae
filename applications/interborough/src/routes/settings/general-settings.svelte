<script lang="ts">
  /**
   * The body of Settings › General (board SettingsShell, "General, /settings"): the Bureau's
   * settings in four sections (Tools, Runs, Storage, Your preferences), one Cinder `SettingRow` each,
   * and the sticky banner that counts the saved changes waiting for a restart. Every setting saves
   * when its field is left and says so on its own row (`settings-autosave.svelte.ts`); there is no
   * page-level Save. The page follows the Bureau: a change made elsewhere is taken in for every
   * setting that is not being edited.
   *
   * The Bureau's `engine.*` keys are never shown under that name: they sit under Runs. In remote mode
   * the settings the deployment locks, and the storage backend, move into a "Remote deployment"
   * card, where each says who owns it. The preferences are this browser's: the theme, the sidebar,
   * the agent a new chat starts with and the keyboard.
   */
  import {
    CopyableValue,
    Collapsible,
    FormSection,
    Segment,
    SegmentedControl,
    Select,
    SettingRow,
    Toggle,
    formatTimeOfDay,
    validateSchemaFormValue,
  } from '@lostgradient/cinder';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { onDestroy, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import { SETTINGS_COPY } from '../../app/copy/settings.ts';
  import { getKeyboardPreferences } from '../../app/keyboard-preferences.svelte.ts';
  import { getLayoutPreferences } from '../../app/layout-preferences.svelte.ts';
  import { HostRestartFlow } from '../../app/restart/host-restart-flow.svelte.ts';
  import { getTheme } from '../../app/theme-context.ts';
  import type { ThemeMode } from '../../app/theme.svelte.ts';
  import { dismissToast, showToast } from '../../app/toast-host.svelte';
  import {
    getSettings,
    updateSettings,
    type SettingKeyState,
    type SettingsSchema,
    type SettingsSnapshot,
  } from '../../lib/bureau-settings.ts';
  import { agentLabel } from '../../lib/agent-label.ts';
  import { defaultAgentQuery, listAgentsWithReadiness } from '../../lib/default-agent.ts';
  import { getHostPaths } from '../../lib/host-paths.ts';
  import { phoneViewport } from '../../lib/phone-viewport.svelte.ts';
  import { readPreferredAgent, writePreferredAgent } from '../../lib/preferred-agent.ts';
  import { queryKeys } from '../../lib/query.ts';
  import { storageFacts } from '../storage/storage-location.ts';
  import EmbedderRow from './embedder-row.svelte';
  import { generalSections } from './general-sections.ts';
  import SettingField from './setting-field.svelte';
  import { SettingsAutosave } from './settings-autosave.svelte.ts';
  import { controlFor, settingLabel, type Control } from './settings-controls.ts';
  import { numbersCommitted } from './settings-form-schema.ts';
  import { SettingsForm } from './settings-form.svelte.ts';
  import SettingsRestartNotice from './settings-restart-notice.svelte';
  import { SettingsRevert } from './settings-revert.svelte.ts';

  interface Props {
    schema: SettingsSchema;
    snapshot: SettingsSnapshot;
  }

  let { schema, snapshot }: Props = $props();

  const queryClient = useQueryClient();
  const theme = getTheme();
  const layout = getLayoutPreferences();
  const keyboard = getKeyboardPreferences();
  /** General's rows remain side by side above the desktop settings viewport. */
  const generalRowsStacked = new MediaQuery('(max-width: 63.99rem)', false);

  const hostPaths = createQuery(
    () => ({
      queryKey: queryKeys.hostPaths(),
      queryFn: ({ signal }) => getHostPaths({ signal }),
      retry: false,
    }),
    undefined,
  );
  const remote = $derived(hostPaths.data?.mode === 'remote');
  // The one host path Settings shows: the folder the installation keeps its data in.
  const dataFolder = $derived(storageFacts(hostPaths.data).location);

  const controls = new Map<string, Control>(
    untrack(() => Object.entries(schema).map(([key, node]) => [key, controlFor(key, node)])),
  );

  /** What a key without a state from the Bureau is: a live key nothing holds. */
  const UNKNOWN_STATE: SettingKeyState = { apply: 'live', locked: false, pendingRestart: false };

  function stateOf(key: string): SettingKeyState {
    return snapshot.keys[key] ?? UNKNOWN_STATE;
  }

  async function validate(key: string, value: unknown): Promise<string | undefined> {
    const node = schema[key];
    if (node === undefined) return undefined;
    const result = await validateSchemaFormValue(node, value);
    return result.valid ? undefined : (result.issues[0]?.message ?? SETTINGS_COPY.invalidValue);
  }

  function committed(key: string, value: unknown): boolean {
    const node = schema[key];
    return node === undefined || numbersCommitted(node, value);
  }

  const form = new SettingsForm(controls, (key) => stateOf(key).locked, validate, committed);
  untrack(() => form.load(snapshot));

  /** Reads the settings again, into the page's own query. */
  const readSettings = (): Promise<SettingsSnapshot> =>
    queryClient.fetchQuery({
      queryKey: queryKeys.settings.snapshot(),
      queryFn: ({ signal }) => getSettings({ signal }),
      staleTime: 0,
    });

  const autosave = new SettingsAutosave({
    form,
    update: (patch, expectedRevision) => updateSettings(patch, expectedRevision),
    read: readSettings,
  });

  // The restart banner's Revert, and the Undo toast it leaves until the page is left.
  const revert = new SettingsRevert({
    form,
    update: (patch, expectedRevision) => updateSettings(patch, expectedRevision),
    read: readSettings,
    showUndo: (message, undo) => showToast(message, { undo }),
    dismiss: dismissToast,
    fail: (message) => void showToast(message, { variant: 'danger' }),
  });
  onDestroy(() => revert.dispose());

  // The settings were read again: every setting not being edited takes them. A save in flight
  // reads them again itself and takes them when it is done, so this waits for it.
  $effect(() => {
    const latest = snapshot;
    if (autosave.busy) return;
    untrack(() => {
      if (latest.revision !== form.revision) form.rebase(latest);
    });
  });

  const sections = $derived(
    generalSections(Object.keys(schema), (key) => stateOf(key).locked, remote),
  );

  /** The settings that wait for a restart, in the order the page lists them. */
  const restartKeys = $derived(
    sections.flatMap((section) => section.keys).filter((key) => stateOf(key).pendingRestart),
  );

  const restartFlow = new HostRestartFlow<SettingsSnapshot>({
    read: () => getSettings(),
    waiting: (current) => Object.values(current.keys).some((key) => key.pendingRestart),
  });
  onDestroy(() => restartFlow.dispose());

  /** When the host came back, and which settings the restart applied, for their rows ("In effect since 10:44 AM"). */
  let appliedAt = $state<number | undefined>(undefined);
  let appliedLabels = $state<readonly string[]>([]);
  $effect(() => {
    if (restartFlow.phase !== 'back') return;
    untrack(() => {
      appliedAt = Date.now();
      appliedLabels = restartFlow.intent.changes;
      void queryClient.invalidateQueries();
    });
  });

  /** The embedder the setting holds, else the one it applies by while it holds none. */
  function embedderStored(key: string): string | undefined {
    const held = snapshot.values[key];
    if (typeof held === 'string' && held !== '') return held;
    const applied = snapshot.effective[key];
    return typeof applied === 'string' && applied !== '' ? applied : undefined;
  }

  function appliedNoteOf(key: string): string | undefined {
    if (appliedAt === undefined || !appliedLabels.includes(settingLabel(key))) return undefined;
    return SETTINGS_COPY.general.inEffectSince(formatTimeOfDay(appliedAt));
  }

  // The agents a new chat can start with, and the one it starts with now.
  const agents = createQuery(
    () => ({
      queryKey: [...queryKeys.agents.list(), 'readiness'] as const,
      queryFn: () => listAgentsWithReadiness(),
      retry: false,
    }),
    undefined,
  );
  const defaultAgent = createQuery(() => defaultAgentQuery(), undefined);
  let preferredAgent = $state<string | undefined>(readPreferredAgent());
  const agentChoice = $derived(preferredAgent ?? defaultAgent.data ?? '');

  function chooseAgent(name: string): void {
    preferredAgent = name;
    writePreferredAgent(name);
    void queryClient.invalidateQueries({ queryKey: queryKeys.agents.default() });
  }

  const THEME_OPTIONS: readonly ThemeMode[] = ['system', 'light', 'dark'];
</script>

{#snippet backendRow(remoteMode: boolean)}
  {@const copy = SETTINGS_COPY.general.storageBackend}
  <div class="weft-general__row" data-setting={copy.identifier}>
    <SettingRow
      id="weft-setting-storage-backend"
      label={copy.label}
      {...phoneViewport.current ? {} : { identifier: copy.identifier }}
      description={remoteMode ? copy.remoteDescription : copy.description}
      {...remoteMode ? { managed: { message: copy.setByDeployment } } : {}}
      stacked={generalRowsStacked.current}
    >
      {#snippet control()}
        <span class="weft-general__value" data-testid="storage-backend-value"
          >{remoteMode ? copy.remote : copy.local}</span
        >
      {/snippet}
    </SettingRow>
  </div>
{/snippet}

{#snippet field(key: string, remoteCard: boolean)}
  {@const node = schema[key]}
  {@const control = controls.get(key)}
  {#if node !== undefined && control !== undefined && control.kind === 'choice' && control.source === 'embedders'}
    <!-- The embedder is picked from the ones memory can use, and a switch is confirmed before it is written. -->
    <EmbedderRow
      name={key}
      {node}
      keyState={stateOf(key)}
      stored={embedderStored(key)}
      stacked={generalRowsStacked.current}
    />
  {:else if node !== undefined && control !== undefined}
    <SettingField
      name={key}
      {node}
      {control}
      {form}
      keyState={stateOf(key)}
      {autosave}
      controlAppearance="outlined"
      controlQuietBorder
      controlStacked={generalRowsStacked.current}
      inForce={snapshot.effective[key]}
      appliedNote={appliedNoteOf(key)}
      reverted={revert.isReverted(key)}
      descriptionOverride={remoteCard ? SETTINGS_COPY.general.remoteDescriptions[key] : undefined}
      onEdit={() => revert.forget(key)}
    />
  {/if}
{/snippet}

<SettingsRestartNotice
  keys={restartKeys}
  {snapshot}
  flow={restartFlow}
  {revert}
  saving={autosave.busy}
/>

<div class="weft-general__content" role="group" aria-label={SETTINGS_COPY.formLabel}>
  {#if phoneViewport.current}
    <!-- The page header omits its description on a phone, so keep General's save timing beside the
         settings it describes instead of leaving it implicit above the section selector. -->
    <p class="weft-general__autosave-guidance" data-testid="settings-autosave-guidance">
      {SETTINGS_COPY.general.intro}
    </p>
  {/if}
  {#each sections as section (section.id)}
    {#if section.id === 'advanced'}
      <Collapsible
        trigger={SETTINGS_COPY.general.sections.advanced.title}
        chevron="start"
        variant="flat"
        idBase="weft-settings-advanced"
        data-testid="settings-advanced"
      >
        <!-- A flat list has no card to pad its rows, so the list spaces them. -->
        <FormSection columns={1} class="weft-general__advanced">
          {#each section.keys as key (key)}
            {@render field(key, false)}
          {/each}
        </FormSection>
      </Collapsible>
    {:else}
      <FormSection
        grouped
        borderTone="muted"
        heading={SETTINGS_COPY.general.sections[section.id].title}
        {...section.id === 'runs'
          ? { description: SETTINGS_COPY.general.sections.runs.description }
          : {}}
      >
        {#if section.id === 'storage'}
          {@render backendRow(false)}
        {:else if section.id === 'remote'}
          {@render backendRow(true)}
        {/if}
        {#each section.keys as key (key)}
          {@render field(key, section.id === 'remote')}
        {/each}
      </FormSection>
    {/if}
  {/each}

  <FormSection
    grouped
    borderTone="muted"
    heading={SETTINGS_COPY.general.sections.preferences.title}
    description={SETTINGS_COPY.general.sections.preferences.description}
  >
    {#if theme !== undefined}
      {@const copy = SETTINGS_COPY.general.preferences.theme}
      <div class="weft-general__row" data-setting={copy.identifier}>
        <SettingRow
          id="weft-setting-theme"
          label={copy.label}
          {...phoneViewport.current ? {} : { identifier: copy.identifier }}
          description={copy.description}
          stacked={generalRowsStacked.current}
        >
          {#snippet control()}
            <SegmentedControl
              id="weft-setting-theme"
              label={copy.label}
              labelVisible={false}
              value={theme.mode}
              onValueChange={(mode: ThemeMode) => theme.set(mode)}
            >
              {#each THEME_OPTIONS as mode (mode)}
                <Segment value={mode}>{copy.options[mode]}</Segment>
              {/each}
            </SegmentedControl>
          {/snippet}
        </SettingRow>
      </div>
    {/if}
    {#if layout !== undefined}
      {@const copy = SETTINGS_COPY.general.preferences.sidebar}
      <div class="weft-general__row" data-setting={copy.identifier}>
        <SettingRow
          id="weft-setting-sidebar"
          label={copy.label}
          {...phoneViewport.current ? {} : { identifier: copy.identifier }}
          description={copy.description}
          stacked={generalRowsStacked.current}
        >
          {#snippet control()}
            <Select
              id="weft-setting-sidebar"
              label={copy.label}
              labelVisible={false}
              appearance="outlined"
              quietBorder
              value={layout.sidebarCollapsed ? 'collapsed' : 'expanded'}
              options={[
                { value: 'expanded', label: copy.options.expanded },
                { value: 'collapsed', label: copy.options.collapsed },
              ]}
              onchange={(event) =>
                layout.setSidebarCollapsed(event.currentTarget.value === 'collapsed')}
            />
          {/snippet}
        </SettingRow>
      </div>
    {/if}
    {#if (agents.data ?? []).length > 0}
      {@const copy = SETTINGS_COPY.general.preferences.defaultAgent}
      <div class="weft-general__row" data-setting={copy.identifier}>
        <SettingRow
          id="weft-setting-default-agent"
          label={copy.label}
          {...phoneViewport.current ? {} : { identifier: copy.identifier }}
          description={copy.description}
          stacked={generalRowsStacked.current}
        >
          {#snippet control()}
            <Select
              id="weft-setting-default-agent"
              label={copy.label}
              labelVisible={false}
              appearance="outlined"
              quietBorder
              value={agentChoice}
              options={(agents.data ?? [])
                .filter((agent) => agent.ready || agent.name === agentChoice)
                .map((agent) => ({
                  value: agent.name,
                  label: agentLabel(agent.name, agents.data),
                }))}
              onchange={(event) => chooseAgent(event.currentTarget.value)}
            />
          {/snippet}
        </SettingRow>
      </div>
    {/if}
    {#if keyboard !== undefined}
      {@const copy = SETTINGS_COPY.general.preferences.singleKey}
      <div class="weft-general__row" data-setting={copy.identifier}>
        <SettingRow
          id="weft-settings-single-key-shortcuts"
          label={copy.label}
          {...phoneViewport.current ? {} : { identifier: copy.identifier }}
          description={copy.description}
          stacked={generalRowsStacked.current}
        >
          {#snippet control()}
            <Toggle
              id="weft-settings-single-key-shortcuts"
              label={copy.label}
              checked={keyboard.singleKeyShortcuts}
              onValueChange={(enabled) => keyboard.setSingleKeyShortcuts(enabled)}
            />
          {/snippet}
        </SettingRow>
      </div>
    {/if}
  </FormSection>

  <!-- Owner, 2026-11-19: a block of derived host paths and provider secret references was no
       setting. One row, the data folder, for troubleshooting, with its Copy button; secret
       references never render. -->
  {#if dataFolder !== undefined}
    <FormSection grouped borderTone="muted" heading={SETTINGS_COPY.about.title}>
      <div class="weft-general__row" data-setting="data-folder">
        <SettingRow
          id="weft-settings-data-folder"
          label={SETTINGS_COPY.about.dataFolder}
          description={SETTINGS_COPY.about.dataFolderDescription}
          stacked={generalRowsStacked.current}
        >
          {#snippet control()}
            <CopyableValue
              value={dataFolder}
              label={SETTINGS_COPY.about.copyDataFolder}
              copiedLabel={SETTINGS_COPY.about.dataFolderCopied}
              data-testid="settings-data-folder"
            />
          {/snippet}
        </SettingRow>
      </div>
    </FormSection>
  {/if}
</div>

<style>
  .weft-general__content {
    grid-area: content;
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-8);
    max-inline-size: var(--ib-settings-content-width);
    min-inline-size: 0;
  }

  .weft-general__value {
    font-weight: var(--cinder-font-semibold);
    white-space: nowrap;
  }

  /* General is the one Settings section whose header description is intentionally compacted on a
     phone. The same sentence stays immediately before its first editable row. */
  .weft-general__autosave-guidance {
    margin: 0;
    font-size: var(--cinder-text-sm);
    line-height: var(--cinder-leading-normal);
    color: var(--cinder-text-muted);
  }

  /* Advanced has no surrounding grouped card. Use the shared section gap to preserve the visual
     separation between the end of one setting's explanation and the next setting's heading. */
  :global(.weft-general__advanced) {
    --cinder-form-section-gap: var(--cinder-space-6);
  }
</style>
