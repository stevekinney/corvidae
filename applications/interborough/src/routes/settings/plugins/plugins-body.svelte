<script lang="ts">
  /**
   * The body of Settings › Plugins (board PageSettingsSections, "Plugins, /settings/plugins"): the
   * plugins Interborough loaded at startup as a list with the open one beside it, under the restart
   * notice every section of Settings shares. The notice counts the plugins that wait for a restart
   * with the settings that do, and Revert and Restart now act on both.
   *
   * A plugin's switch is a draft the page holds (`plugin-drafts.svelte.ts`); Restart now writes each
   * switched plugin and restarts the host (`application/restart/restart-flow.svelte.ts`), then waits for the host to
   * answer again. A plugin's configuration is saved by its own Save and waits for a restart. A
   * secret is saved at once, because it needs no restart. The page reads `GET /host/plugins`; whether
   * the host may be changed at all is the host's to say (`lockReason`).
   */
  import {
    Alert,
    Badge,
    Banner,
    Button,
    EmptyState,
    Link,
    ListDetail,
    SelectableRow,
  } from '@lostgradient/cinder';
  import { ChevronRight } from '@lucide/svelte';
  import {
    createMutation,
    createQuery,
    useQueryClient,
    type CreateQueryResult,
  } from '@tanstack/svelte-query';
  import { onDestroy, tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import { PLUGINS_COPY } from '~/src/application/copy/plugins.ts';
  import { SETTINGS_COPY } from '~/src/application/copy/settings.ts';
  import type { RestartIntent } from '~/src/application/restart/host-restart-flow.svelte.ts';
  import { dismissToast, showToast } from '~/src/application/toast-host.svelte';
  import {
    getSettings,
    updateSettings,
    type SettingKeyState,
    type SettingsSchema,
    type SettingsSnapshot,
  } from '~/src/lib/bureau-settings.ts';
  import {
    didNotLoadCount,
    HostPluginError,
    PluginsReadError,
    type PluginProblem,
    type PluginsSnapshot,
    type PluginStanding,
  } from '~/src/lib/host-plugins.ts';
  import { codexSetupBadge, getCodexSetup, installCodex } from '~/src/lib/host-codex.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { routerSelectionLocationFor } from '~/src/lib/router-selection-location.ts';
  import ConnectDialog from '../models/connect-dialog.svelte';
  import { controlFor, settingLabel, type Control } from '../settings-controls.ts';
  import { SettingsForm } from '../settings-form.svelte.ts';
  import SettingsRestartNotice from '../settings-restart-notice.svelte';
  import { SettingsRevert } from '../settings-revert.svelte.ts';
  import DisableDialog from './disable-dialog.svelte';
  import EnableDialog from './enable-dialog.svelte';
  import { focusConfiguration } from './focus-configuration.ts';
  import PluginDetail from './plugin-detail.svelte';
  import { PluginDrafts } from './plugin-drafts.svelte.ts';
  import PluginProblemCard from './plugin-problem-card.svelte';
  import {
    clashCounterpart,
    isShadowed,
    listKey,
    NO_RUNS,
    providerOf,
    restartBackWords,
    sourceWord,
    statusOf,
    unavailableAfterDisable,
    type InFlightRuns,
  } from '~/src/lib/plugin-presentation.ts';
  import { revertPlugins } from './plugin-revert.ts';
  import { readInFlightRuns } from './plugin-runs.ts';
  import { RestartFlow } from '~/src/application/restart/restart-flow.svelte.ts';
  import SecretDialog, { type SecretTarget } from '~/src/lib/secret-dialog.svelte';
  import UnloadedFolders from './unloaded-folders.svelte';

  interface Props {
    /** The read of the host's plugins, which the page starts before the settings are in. */
    plugins: CreateQueryResult<PluginsSnapshot, Error>;
    schema: SettingsSchema;
    snapshot: SettingsSnapshot;
  }

  let { plugins, schema, snapshot: settings }: Props = $props();

  const copy = PLUGINS_COPY;
  /** A phone: the open plugin's pane takes no inset of its own, so its text starts at the page's edge. */
  const phone = new MediaQuery('(max-width: 39.99rem)', false);
  const compact = new MediaQuery('(max-width: 63.99rem)', false);
  const queryClient = useQueryClient();
  const selectionLocation = routerSelectionLocationFor('/settings/plugins');

  // The settings machinery the notice shares with the other sections: a form over the schema holds
  // the drafts Revert writes through, and the revision it writes against.
  const controls = new Map<string, Control>(
    untrack(() => Object.entries(schema).map(([key, node]) => [key, controlFor(key, node)])),
  );
  const UNKNOWN_STATE: SettingKeyState = { apply: 'live', locked: false, pendingRestart: false };
  const stateOf = (key: string): SettingKeyState => settings.keys[key] ?? UNKNOWN_STATE;
  const form = new SettingsForm(controls, (key) => stateOf(key).locked);
  untrack(() => form.load(settings));

  const readSettings = (): Promise<SettingsSnapshot> =>
    queryClient.fetchQuery({
      queryKey: queryKeys.settings.snapshot(),
      queryFn: ({ signal }) => getSettings({ signal }),
      staleTime: 0,
    });

  const revert = new SettingsRevert({
    form,
    update: (patch, expectedRevision) => updateSettings(patch, expectedRevision),
    read: readSettings,
    showUndo: (message, undo) => showToast(message, { undo }),
    dismiss: dismissToast,
    fail: (message) => void showToast(message, { variant: 'danger' }),
  });
  onDestroy(() => revert.dispose());

  // The settings were read again: every setting takes them.
  $effect(() => {
    const latest = settings;
    untrack(() => {
      if (latest.revision !== form.revision) form.rebase(latest);
    });
  });

  /** The settings that wait for a restart, in the schema's order. */
  const restartKeys = $derived(Object.keys(schema).filter((key) => stateOf(key).pendingRestart));

  const drafts = new PluginDrafts();
  const flow = new RestartFlow();
  onDestroy(() => flow.dispose());

  let disabling = $state<PluginStanding | null>(null);
  /** The runs of the plugin's agents that are going, read before its disable question opens. */
  let disablingRuns = $state<InFlightRuns>(NO_RUNS);
  /** The plugin whose runs are being read, so its switch waits and a second press asks nothing. */
  let checking = $state<string | null>(null);
  let enabling = $state<PluginStanding | null>(null);
  let secret = $state<SecretTarget | null>(null);
  let connecting = $state<string | null>(null);
  // The open plugin's key. The list fills it from the address, and a problem's `Show both` sets it.
  let openKey = $state<string | null>(null);
  let listDetailFrame: HTMLDivElement | undefined = $state();

  $effect(() => {
    const frame = listDetailFrame;
    if (openKey === null || frame === undefined) return;
    let cancelled = false;
    const revealSelectedCodex = async (): Promise<void> => {
      await tick();
      if (cancelled) return;
      const list = frame.querySelector<HTMLElement>(
        '[data-cinder-layout="split"] .cinder-list-detail__rows',
      );
      if (list === null) return;
      const selectedCodex = list.querySelector<HTMLElement>(
        '.cinder-list-detail__row:has([data-plugin-row="codex"][aria-current="true"])',
      );
      if (selectedCodex === null) return;
      // Reveal deep links in the list without scrolling Settings or the details pane.
      const top = list.getBoundingClientRect().top;
      const bottom = top + list.clientHeight;
      const row = selectedCodex.getBoundingClientRect();
      if (row.bottom > bottom) list.scrollTop += Math.ceil(row.bottom - bottom);
      else if (row.top < top) list.scrollTop -= Math.ceil(top - row.top);
    };
    void revealSelectedCodex();
    const layout = new MutationObserver(() => void revealSelectedCodex());
    layout.observe(frame, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-cinder-layout'],
    });
    const size = new ResizeObserver(() => void revealSelectedCodex());
    size.observe(frame);
    return () => {
      cancelled = true;
      layout.disconnect();
      size.disconnect();
    };
  });
  /** Whether the person gave up on a read that took longer than usual. */
  let canceled = $state(false);
  let reverting = $state(false);

  const snapshot = $derived(plugins.data);
  const codexSetup = createQuery(
    () => ({
      queryKey: ['host', 'codex'],
      queryFn: ({ signal }) => getCodexSetup(signal),
      staleTime: 0,
      enabled: snapshot?.plugins.some((plugin) => plugin.descriptor.name === 'codex') === true,
      retry: false,
    }),
    undefined,
  );
  // The detail pane remounts at layout breakpoints. Keep the install on the Plugins page.
  const codexInstall = createMutation(() => ({
    mutationFn: () => installCodex(),
    onSuccess: async (setup) => {
      queryClient.setQueryData(['host', 'codex'], setup);
      await plugins.refetch();
    },
  }));
  const showVersions = $derived(
    snapshot?.plugins.some(
      (plugin) => plugin.descriptor.version !== snapshot.plugins[0]?.descriptor.version,
    ) ?? false,
  );
  const showSourceKinds = $derived(
    snapshot?.plugins.some((plugin) => plugin.source !== snapshot.plugins[0]?.source) ?? false,
  );
  const loading = $derived(snapshot === undefined && !plugins.isError && !canceled);
  const locked = $derived(snapshot?.lockReason !== undefined);
  // Apart from `locked`: a secret is still saved and removed by a caller who may not configure.
  const configurationLocked = $derived(snapshot?.configurationLockReason !== undefined);
  // The open plugin's configuration section says it beside the form, so the page does not repeat it.
  let noticeBesideForm = $state(false);
  // A switch held from before the permission went is one the host would refuse.
  $effect(() => {
    if (!configurationLocked) return;
    untrack(() => {
      drafts.discard();
      disabling = null;
      enabling = null;
    });
  });
  /** The plugins that wait for a restart: the switches the page holds and the choices the host stores. */
  const waiting = $derived(snapshot === undefined ? [] : drafts.changed(snapshot));

  // What a write reached the host with is no longer a draft, and neither is a change made elsewhere
  // that now matches one.
  $effect(() => {
    const current = plugins.data;
    if (current !== undefined) untrack(() => drafts.reconcile(current));
  });

  // The host answered again, or said it did not restart: the page shows what it reports now.
  $effect(() => {
    const result = flow.result;
    if (result === undefined) return;
    untrack(() => {
      queryClient.setQueryData(queryKeys.hostPlugins(), result.plugins);
      queryClient.setQueryData(queryKeys.settings.snapshot(), result.settings);
      if (flow.phase === 'back') {
        drafts.discard();
        // The host started again: what the rest of the application kept is from the host that stopped.
        void queryClient.invalidateQueries();
      }
    });
  });

  // The host applied every write at once: nothing waits for a restart, so nothing is a draft.
  $effect(() => {
    if (!flow.saved) return;
    untrack(() => {
      drafts.discard();
      showToast(copy.banner.saved, { variant: 'success' });
      if (flow.result === undefined) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.hostPlugins() });
      }
    });
  });

  // A write that failed part way left some plugins written; the page reads them again.
  $effect(() => {
    if (flow.refusal !== undefined) {
      untrack(() => {
        if (flow.forbidden) drafts.discard();
        void queryClient.invalidateQueries({ queryKey: queryKeys.hostPlugins() });
      });
    }
  });

  /**
   * What the restart applies, in the names a person reads: the settings that wait, and the plugins
   * the page holds a change for or the host stores one for.
   */
  function intentFor(current: PluginsSnapshot, turningOff?: PluginStanding): RestartIntent {
    const changed = drafts.changed(current);
    const changes = [
      ...restartKeys.map(settingLabel),
      ...changed.map((plugin) => plugin.descriptor.title),
    ];
    // The plugin turned off is the only plugin change: the dialog and the banner then say what
    // became of it, even while a setting also waits for the restart (board PageSettingsSections,
    // "Disable, failed" and "Disable, back up").
    const alone =
      turningOff !== undefined &&
      changed.length === 1 &&
      changed[0]?.descriptor.name === turningOff.descriptor.name;
    return alone
      ? {
          changes,
          disabling: {
            title: turningOff.descriptor.title,
            unavailable: unavailableAfterDisable(turningOff),
          },
        }
      : { changes };
  }

  function restart(turningOff?: PluginStanding): void {
    if (snapshot === undefined) return;
    void flow.run(
      drafts.pendingWrites(snapshot),
      // A setting that waits for a restart is restarted for too, with or without a plugin change.
      restartKeys.length > 0 || snapshot.plugins.some((plugin) => plugin.restartRequired),
      intentFor(snapshot, turningOff),
    );
  }

  /** Puts every waiting plugin back to what the host runs, and drops the switches the page holds. */
  async function revertWaiting(): Promise<void> {
    if (snapshot === undefined) return;
    reverting = true;
    const stored = waiting;
    drafts.discard();
    flow.rejection = undefined;
    try {
      await revertPlugins(stored);
    } catch (error) {
      showToast(
        error instanceof HostPluginError && error.kind === 'forbidden'
          ? copy.operatorOnly
          : SETTINGS_COPY.general.reverted.revertFailed,
        { variant: 'danger' },
      );
    } finally {
      reverting = false;
      await queryClient.invalidateQueries({ queryKey: queryKeys.hostPlugins() });
    }
  }

  // A confirmation's restart writes everything the page holds, so it lists the other switches it
  // will write.
  const otherChanges = $derived.by(() => {
    const target = disabling ?? enabling;
    return snapshot === undefined || target === null
      ? []
      : drafts.pendingWrites(snapshot).filter((change) => change.name !== target.descriptor.name);
  });

  /**
   * Pressing a plugin's switch off reads the runs its agents have going first, then opens the one
   * question with the answer (COR-2235). A read that fails still opens it, and says so.
   */
  async function askDisable(target: PluginStanding): Promise<void> {
    if (checking !== null) return;
    checking = target.descriptor.name;
    try {
      disablingRuns = await readInFlightRuns(queryClient, target);
    } finally {
      checking = null;
    }
    disabling = target;
  }

  /** Turns the plugin off or on, as the person confirmed, and restarts so the host loads what is left. */
  function confirmSwitch(plugin: PluginStanding, enabled: boolean): void {
    drafts.setEnabled(plugin, enabled);
    disabling = null;
    enabling = null;
    // Only a plugin turned off is named in the dialog and the banner after it.
    restart(enabled ? undefined : plugin);
  }

  /**
   * After a startup where something did not load, the problems of every plugin are listed above the
   * list, each under the plugin's name (board PageSettingsSections, "Plugin problems"), so what to
   * fix is in one place and each plugin's page need not draw them again.
   */
  const attention = $derived.by(() => {
    if (snapshot === undefined || didNotLoadCount(snapshot) === 0) return [];
    return snapshot.plugins.flatMap((plugin) =>
      plugin.problems.map((problem, index) => ({
        key: `${listKey(snapshot, plugin)}#${String(index)}`,
        plugin,
        problem,
      })),
    );
  });

  /** Adds the missing secret `key` of a plugin: a provider through the connect flow, any other in the secret dialog. */
  function addSecret(plugin: PluginStanding, key: string): void {
    const provider = providerOf(plugin);
    if (provider !== undefined) connecting = provider;
    else secret = { plugin: plugin.descriptor.name, key };
  }

  /** Opens the plugin and moves to its configuration, which is where a setting the host refused is fixed. */
  async function fixSetting(plugin: PluginStanding): Promise<void> {
    if (snapshot === undefined) return;
    openKey = listKey(snapshot, plugin);
    await tick();
    focusConfiguration(plugin.descriptor.name);
  }

  // What `Show both` does for a name clash: open the other plugin that holds the name, or nothing
  // when that plugin is not in the list.
  function showBoth(plugin: PluginStanding, problem: PluginProblem): (() => void) | undefined {
    if (snapshot === undefined) return undefined;
    const other = clashCounterpart(snapshot, plugin, problem);
    if (other === undefined) return undefined;
    const key = listKey(snapshot, other);
    return () => (openKey = key);
  }

  const saveFailedWords = $derived(
    flow.refusal !== 'save-failed'
      ? ''
      : flow.forbidden
        ? // Once the plugins are read again, the page's own notice says it.
          configurationLocked
          ? ''
          : copy.operatorOnly
        : flow.rejection === undefined
          ? copy.banner.failed
          : copy.banner.rejected(flow.rejection.plugin),
  );

  const failureStatus = $derived(
    plugins.error instanceof PluginsReadError ? plugins.error.status : undefined,
  );

  function cancelLoading(): void {
    canceled = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.hostPlugins() });
  }

  function tryAgain(): void {
    canceled = false;
    void plugins.refetch();
  }
</script>

<SettingsRestartNotice
  keys={restartKeys}
  snapshot={settings}
  {flow}
  {revert}
  restartVariant="primary"
  extra={{
    labels: waiting.map((plugin) => plugin.descriptor.title),
    revert: configurationLocked ? undefined : revertWaiting,
    busy: reverting,
  }}
  onRestart={() => restart()}
  back={flow.phase === 'back' ? restartBackWords(flow.intent, flow.result?.plugins) : undefined}
/>

<div class="ib-plugins" data-testid="plugins-body">
  {#if locked}
    <Alert variant="info" data-testid="plugins-locked">
      <p class="ib-plugins__alert">{copy.locked}</p>
    </Alert>
  {:else if configurationLocked && !noticeBesideForm}
    <Alert variant="info" data-testid="plugins-operator-only">
      <p class="ib-plugins__alert">{copy.operatorOnly}</p>
    </Alert>
  {/if}

  {#if saveFailedWords !== ''}
    <Alert variant="danger" data-testid="plugins-restart-refused">
      <p class="ib-plugins__alert">{saveFailedWords}</p>
    </Alert>
  {/if}

  {#if snapshot !== undefined && attention.length > 0}
    <section
      class="ib-plugins__attention"
      aria-label={copy.problems.listLabel}
      data-testid="plugins-attention"
    >
      {#each attention as entry (entry.key)}
        <PluginProblemCard
          problem={entry.problem}
          plugin={entry.plugin}
          owner={entry.plugin.descriptor.title}
          locked={locked || isShadowed(snapshot, entry.plugin)}
          onSecret={(key) => addSecret(entry.plugin, key)}
          {...configurationLocked ? {} : { onFixSetting: () => void fixSetting(entry.plugin) }}
          onShowBoth={showBoth(entry.plugin, entry.problem)}
        />
      {/each}
    </section>
  {/if}
  {#if snapshot !== undefined && snapshot.plugins.length === 0 && snapshot.unloaded.length === 0}
    <EmptyState
      kind="first-use"
      headingLevel={2}
      title={copy.empty.title}
      description={copy.empty.description}
    />
  {:else if loading || (snapshot?.plugins.length ?? 0) > 0}
    <!-- Keep the measured panes mounted while the loading rows give way to the plugin list. -->
    <div
      class="ib-plugins__frame"
      bind:this={listDetailFrame}
      data-shortcut-region="list-detail"
      data-testid={loading ? 'plugins-loading' : undefined}
    >
      <ListDetail
        items={[...(snapshot?.plugins ?? [])]}
        key={(plugin) =>
          snapshot === undefined ? plugin.descriptor.name : listKey(snapshot, plugin)}
        label={copy.listLabel}
        detailLabel={copy.detailLabel}
        emptyTitle={copy.emptyDetail.title}
        emptyDescription={copy.emptyDetail.description}
        {loading}
        loadingLabel={copy.loading.label}
        onLoadingCancel={cancelLoading}
        bind:selectedKey={openKey}
        openFirst
        selectionParameter={loading ? null : 'plugin'}
        {selectionLocation}
        flushDetail={!loading && phone.current}
        flushList={!loading && compact.current}
        storageKey="interborough-settings-plugins"
      >
        {#snippet header()}
          <div class="ib-plugins__list-top">
            {#if snapshot !== undefined}
              <h2 class="ib-plugins__heading" data-testid="plugins-count">
                {copy.listHeader.count(snapshot.plugins.length)}
              </h2>
            {/if}
            {#if !loading}
              <Link href={copy.listHeader.howToAddHref} external>{copy.listHeader.howToAdd}</Link>
            {/if}
          </div>
        {/snippet}
        {#snippet list(plugin, row)}
          {#if snapshot !== undefined}
            {@const status = statusOf(
              plugin,
              isShadowed(snapshot, plugin) ? plugin.enabled : drafts.enabledOf(plugin),
            )}
            {@const setupBadge =
              plugin.descriptor.name === 'codex' ? codexSetupBadge(codexSetup.data) : undefined}
            <SelectableRow
              selected={row.selected}
              selectedState="current"
              onclick={row.open}
              clampDescription={false}
              data-plugin-row={plugin.descriptor.name}
            >
              {#snippet title()}
                <span class="ib-plugins__row-line">
                  <span class="ib-plugins__row-name">{plugin.descriptor.title}</span>
                  {#if showVersions}
                    <span class="ib-plugins__row-version">{plugin.descriptor.version}</span>
                  {/if}
                  <!-- The cue that the row opens, shown only where the list is a pane of its own. -->
                  <span class="ib-plugins__row-chevron" aria-hidden="true">
                    <ChevronRight size={16} />
                  </span>
                </span>
              {/snippet}
              {#snippet description()}
                <span class="ib-plugins__row-line">
                  <Badge variant={setupBadge === undefined ? status.variant : 'neutral'} size="sm"
                    >{setupBadge ?? status.label}</Badge
                  >
                  {#if showSourceKinds}
                    <span class="ib-plugins__row-kind">{sourceWord(plugin.source)}</span>
                  {/if}
                </span>
                {#if plugin.descriptor.description !== ''}
                  <span class="ib-plugins__row-summary">{plugin.descriptor.description}</span>
                {/if}
              {/snippet}
            </SelectableRow>
          {/if}
        {/snippet}
        {#snippet detail(plugin)}
          {#if snapshot !== undefined}
            <PluginDetail
              {plugin}
              codexSetup={plugin.descriptor.name === 'codex' ? codexSetup.data : undefined}
              installCodex={() => codexInstall.mutate()}
              codexInstalling={codexInstall.isPending}
              codexInstallFailed={codexInstall.isError}
              {drafts}
              locked={locked || isShadowed(snapshot, plugin)}
              configurationLocked={configurationLocked && !locked}
              onNotice={(shown) => (noticeBesideForm = shown)}
              onDisable={(target) => void askDisable(target)}
              checking={checking === plugin.descriptor.name}
              onEnable={(target) => (enabling = target)}
              problemsListed={attention.length > 0}
              onSecret={(target, key) => (secret = { plugin: target.descriptor.name, key })}
              onConnect={(provider) => (connecting = provider)}
              {showBoth}
            />
          {/if}
        {/snippet}
      </ListDetail>
    </div>
  {:else if snapshot === undefined && plugins.isError}
    <Banner
      variant="danger"
      dismissible={false}
      title={copy.loadFailed.title}
      data-testid="plugins-load-failed"
    >
      {copy.loadFailed.description(failureStatus)}
      {#snippet actions()}
        <Button variant="secondary" size="sm" onclick={tryAgain} label={copy.loading.tryAgain} />
        <Button
          variant="ghost"
          size="sm"
          href={router.href('/health')}
          label={copy.loadFailed.openHealth}
        />
      {/snippet}
    </Banner>
  {:else if snapshot === undefined && canceled}
    <div data-testid="plugins-canceled">
      <p class="ib-plugins__alert">{copy.loading.canceled}</p>
      <Button variant="secondary" size="sm" onclick={tryAgain} label={copy.loading.tryAgain} />
    </div>
  {/if}
  {#if snapshot !== undefined && snapshot.unloaded.length > 0}
    <UnloadedFolders folders={snapshot.unloaded} />
  {/if}
</div>

<DisableDialog
  plugin={disabling}
  runs={disablingRuns}
  {otherChanges}
  onConfirm={(plugin) => confirmSwitch(plugin, false)}
  onCancel={() => (disabling = null)}
/>
<EnableDialog
  plugin={enabling}
  {otherChanges}
  onConfirm={(plugin) => confirmSwitch(plugin, true)}
  onCancel={() => (enabling = null)}
/>
<SecretDialog bind:target={secret} />
<ConnectDialog bind:provider={connecting} />

<style>
  .ib-plugins {
    grid-area: content;
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    max-inline-size: var(--ib-settings-measure);
    min-inline-size: 0;
  }

  /* ListDetail fills the height it is given and scrolls each pane, so the frame gives it one. It
     draws no box at any width: the list and the open plugin sit on the page, and ListDetail's
     divider is the one line between them. */
  .ib-plugins__frame {
    block-size: max(32rem, calc(100dvh - 13rem));
    min-inline-size: 0;
    overflow: hidden;
  }

  /* On a phone the list and the open plugin are one pane at a time, flat on the page: the frame's
     fixed height goes, and the open plugin's pane adds no inline inset of its own (COR-2512,
     through ListDetail's `flushDetail`). The list and the open plugin are told apart by the stacked
     layout's own Back button. */
  @media (max-width: 39.99rem) {
    .ib-plugins__frame {
      block-size: auto;
      overflow: visible;
    }
  }

  .ib-plugins__alert {
    margin: 0;
  }

  .ib-plugins__attention {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-inline-size: 0;
  }

  .ib-plugins__list-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
    padding-block: var(--cinder-space-2);
    /* A Link carries its focus-ring room as padding handed back by an equal negative margin, so its
       box ends that far past its words: this keeps the box inside the frame, which clips. */
    padding-inline-end: var(--cinder-space-1);
  }

  .ib-plugins__heading {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: 600;
  }

  .ib-plugins__row-line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--cinder-space-2);
  }

  .ib-plugins__row-name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .ib-plugins__row-version,
  .ib-plugins__row-kind {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    white-space: nowrap;
  }

  /* With the list beside the open plugin, the selected row says which plugin is open. With the list
     alone, a row says it opens: a chevron at its end and the plugin's first line under its status. */
  .ib-plugins__row-chevron,
  .ib-plugins__row-summary {
    display: none;
  }

  .ib-plugins__row-chevron {
    margin-inline-start: auto;
    color: var(--cinder-text-muted);
  }

  .ib-plugins__row-summary {
    margin-block-start: var(--cinder-space-1);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ib-plugins__frame
    :global(
      :is([data-cinder-layout='stacked'], [data-cinder-layout='below']) .ib-plugins__row-chevron
    ) {
    display: inline-flex;
    align-self: center;
  }

  .ib-plugins__frame
    :global(
      :is([data-cinder-layout='stacked'], [data-cinder-layout='below']) .ib-plugins__row-summary
    ) {
    display: block;
  }
</style>
