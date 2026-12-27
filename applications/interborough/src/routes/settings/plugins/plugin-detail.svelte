<script lang="ts">
  /**
   * One plugin (board PageSettingsSections, "Plugins, /settings/plugins", "Demo detail" and
   * "Anthropic detail"): its name and version, what it is, whether it is enabled, where it came from,
   * what it adds under the names a person reads, its configuration
   * as a form with an explicit Save, its secrets, and what uses it. A plugin that is switched off
   * says what it holds back; one that needs a key says where the key goes and offers the one action.
   *
   * The switch writes nothing itself: turning a plugin on or off asks first, in a confirmation that
   * says what the restart does, and putting a switch back to what the host stores only drops the
   * page's draft (`plugin-drafts.svelte.ts`). A secret is saved at once, because it needs no restart. A plugin
   * the host requires has no switch.
   */
  import {
    Badge,
    Button,
    CopyableValue,
    DescriptionList,
    SectionHeading,
    Toggle,
  } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { PLUGINS_COPY } from '~/src/application/copy/plugins.ts';
  import { listAgentDefinitions } from '~/src/lib/agent-definitions.ts';
  import { listAgents } from '~/src/lib/bureau-client.ts';
  import { listSkills } from '~/src/lib/bureau-skills.ts';
  import type { PluginProblem, PluginStanding } from '~/src/lib/host-plugins.ts';
  import { codexSetupBadge, type CodexSetup } from '~/src/lib/host-codex.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import CodexSetupSection from './codex-setup.svelte';
  import PluginConfiguration from './plugin-configuration.svelte';
  import type { PluginDrafts } from './plugin-drafts.svelte.ts';
  import PluginProblemCard from './plugin-problem-card.svelte';
  import { focusConfiguration } from './focus-configuration.ts';
  import {
    contributionGroups,
    heldBackAgents,
    inUseSentence,
    providerOf,
    sourceKind,
    statusOf,
  } from '~/src/lib/plugin-presentation.ts';

  interface Props {
    plugin: PluginStanding;
    codexSetup?: CodexSetup | undefined;
    installCodex: () => void;
    codexInstalling: boolean;
    codexInstallFailed: boolean;
    drafts: PluginDrafts;
    /** Whether the host keeps its plugin choices and secrets in its deployment. */
    locked: boolean;
    /** Whether the caller may not change plugin configuration; secrets are not affected. */
    configurationLocked: boolean;
    /** Asked when a person turns the plugin off, which needs their say-so first. */
    onDisable: (plugin: PluginStanding) => void;
    /** Whether the runs of the plugin's agents are being read for that question: the switch waits. */
    checking?: boolean;
    /** Asked when a person turns the plugin on, which restarts Interborough and so needs their say-so first. */
    onEnable: (plugin: PluginStanding) => void;
    /**
     * Whether the page lists every plugin's problems above the list, so this plugin does not draw
     * them again.
     */
    problemsListed?: boolean;
    /** Asked when a person adds or replaces one of the plugin's secrets. */
    onSecret: (plugin: PluginStanding, key: string) => void;
    /** Asked when a person adds the key of a model provider's plugin, which is tested before it is saved. */
    onConnect: (provider: string) => void;
    /**
     * What opens the other plugin a name clash is with, or nothing when that plugin is not listed
     * (the host's own options can hold a name too).
     */
    showBoth: (plugin: PluginStanding, problem: PluginProblem) => (() => void) | undefined;
    /** Told when the configuration section says who may change plugin settings. */
    onNotice: (shown: boolean) => void;
  }

  let {
    plugin,
    codexSetup,
    installCodex,
    codexInstalling,
    codexInstallFailed,
    drafts,
    locked,
    configurationLocked,
    onDisable,
    checking = false,
    onEnable,
    problemsListed = false,
    onSecret,
    onConnect,
    showBoth,
    onNotice,
  }: Props = $props();

  const copy = PLUGINS_COPY;
  const name = $derived(plugin.descriptor.name);
  const title = $derived(plugin.descriptor.title);
  const enabled = $derived(drafts.enabledOf(plugin));
  const status = $derived(statusOf(plugin, enabled));
  const setupBadge = $derived(codexSetupBadge(codexSetup));
  const running = $derived(plugin.status === 'running');
  const disabled = $derived(plugin.status === 'disabled');
  const provider = $derived(providerOf(plugin));

  // The skills a plugin ships are listed apart from its contributions, and a disabled plugin's
  // agents are the ones the catalog marks unavailable for it; each is read only where it is shown.
  const skills = createQuery(
    () => ({
      queryKey: queryKeys.skills.list(),
      queryFn: ({ signal }) => listSkills({ signal }),
      enabled: running,
      retry: false,
    }),
    undefined,
  );
  const agents = createQuery(
    () => ({
      queryKey: queryKeys.agents.definitions(),
      queryFn: ({ signal }) => listAgentDefinitions({ signal }),
      enabled: disabled,
      retry: false,
    }),
    undefined,
  );

  const groups = $derived(
    contributionGroups(
      plugin,
      (skills.data ?? []).filter((skill) => skill.source.plugin === name),
    ),
  );

  /** The agents the plugin holds back while it is off: its own, with no available agent of the same name. */
  const heldBack = $derived(heldBackAgents(name, agents.data ?? []));

  const codexConsumers = createQuery(
    () => ({
      queryKey: queryKeys.agents.list(),
      queryFn: ({ signal }) => listAgents({ signal }),
      enabled: name === 'codex' && running && setupBadge === undefined,
      retry: false,
    }),
    undefined,
  );
  const codexAgentNames = $derived(
    name !== 'codex'
      ? []
      : (codexConsumers.data ?? [])
          .filter(
            (agent) => agent.visibility !== 'hidden' && agent.tools?.includes('codex:delegate'),
          )
          .map((agent) => agent.displayName),
  );
  const inUse = $derived(inUseSentence(plugin, codexAgentNames));
  /** The problems the page draws as cards here; a missing secret is the Secrets section's to say. */
  const problems = $derived(
    problemsListed ? [] : plugin.problems.filter((problem) => problem.code !== 'secret-missing'),
  );
  /**
   * The secrets a person is shown: all but one the host creates itself (`generated`) that it has not
   * created yet, which it does when the plugin is first enabled and nobody types.
   */
  const secrets = $derived(plugin.secrets.filter((secret) => secret.set || !secret.generated));
  const missingSecret = $derived(secrets.some((secret) => !secret.set));
  // The status line shows beside the title when it says more than the switch does.
  const showStatus = $derived(status.label !== copy.enabled && status.label !== copy.disabled);

  /**
   * Turning a plugin on or off is a restart, so it asks first and the switch is held where it is
   * until the question is answered. Putting a switch back to what the host stores, which only a
   * draft left by a restart that did not finish can ask for, just drops the draft.
   */
  function request(next: boolean): boolean {
    if (next === plugin.enabled) {
      drafts.setEnabled(plugin, next);
      return next;
    }
    if (next) onEnable(plugin);
    else onDisable(plugin);
    return enabled;
  }

  function addKey(key: string): void {
    if (provider !== undefined) onConnect(provider);
    else onSecret(plugin, key);
  }
</script>

<article class="ib-plugin" data-plugin-detail={name}>
  <div class="ib-plugin__top">
    <div class="ib-plugin__identity">
      <div class="ib-plugin__name-row">
        <h3 class="ib-plugin__name">{title}</h3>
        <span class="ib-plugin__version">{plugin.descriptor.version}</span>
      </div>
      <p class="ib-plugin__description">{plugin.descriptor.description}</p>
      {#if codexSetup?.available === false}
        <p class="ib-plugin__description">
          {codexSetup.reason ??
            'Codex runs only where Interborough runs on your own computer, so it is unavailable on this host.'}
        </p>
      {/if}
    </div>
    <div class="ib-plugin__controls">
      {#if setupBadge !== undefined || showStatus}
        <Badge variant={setupBadge === undefined ? status.variant : 'neutral'} size="sm"
          >{setupBadge ?? status.label}</Badge
        >
      {/if}
      {#if plugin.descriptor.required}
        <span class="ib-plugin__always-on">{copy.alwaysOn}</span>
      {:else if codexSetup?.reason === undefined}
        <Toggle
          id={`plugin-enabled-${name}`}
          label={enabled ? copy.enabled : copy.disabled}
          // hidden-label-allowed: the list badge and the switch's position already say whether it is on
          labelVisible={false}
          checked={enabled}
          disabled={locked || configurationLocked || codexSetup?.available === false}
          pending={checking}
          onCheckedChangeRequest={request}
        />
      {/if}
    </div>
  </div>

  {#if disabled && heldBack.length > 0}
    <p class="ib-plugin__holding" data-testid="plugin-holding-back">
      <strong>{copy.holdingBack.lead}</strong>
      {copy.holdingBack.body(heldBack, title)}
    </p>
  {/if}
  {#if !plugin.descriptor.required && !enabled && codexSetup?.reason === undefined}
    <p class="ib-plugin__note">{copy.enableNote}</p>
  {/if}

  {#each problems as problem, index (index)}
    <PluginProblemCard
      {problem}
      {plugin}
      {locked}
      onSecret={(key) => onSecret(plugin, key)}
      {...configurationLocked ? {} : { onFixSetting: () => focusConfiguration(name) }}
      onShowBoth={showBoth(plugin, problem)}
    />
  {/each}

  {#snippet sourceLocation()}
    <CopyableValue value={plugin.location} label={copy.copyLocation} breakHints />
  {/snippet}

  <DescriptionList
    variant="fields"
    items={[
      {
        term: copy.sections.source,
        definition: sourceLocation,
        note:
          name === 'codex' ? 'Part of Interborough, loaded at startup' : sourceKind(plugin.source),
      },
    ]}
  />

  {#if codexSetup?.available}
    <section class="ib-plugin__section">
      <CodexSetupSection
        setup={codexSetup}
        install={installCodex}
        installing={codexInstalling}
        failed={codexInstallFailed}
      />
    </section>
  {/if}

  {#if groups.length > 0}
    <section class="ib-plugin__section" data-testid="plugin-adds">
      <SectionHeading level={4} title={copy.sections.adds} />
      <DescriptionList
        variant="fields"
        items={groups.map((group) => ({
          id: group.kind,
          term: group.label,
          definition: group.items.map((item) => item.title).join(', '),
        }))}
      />
    </section>
  {/if}

  {#key `${name}:${JSON.stringify(plugin.configuration)}`}
    <PluginConfiguration
      {plugin}
      locked={locked || configurationLocked}
      operatorOnly={configurationLocked}
      {onNotice}
    />
  {/key}

  {#if secrets.length > 0}
    <section class="ib-plugin__section" data-testid="plugin-secrets">
      <SectionHeading level={4} title={copy.sections.secrets} />
      <ul class="ib-plugin__secrets">
        {#each secrets as secret (secret.key)}
          <li class="ib-plugin__secret" data-secret={secret.key}>
            <span class="ib-plugin__secret-name">{copy.secrets.label(secret.key)}</span>
            <Badge variant={secret.set ? 'success' : 'neutral'} size="sm">
              {secret.set ? copy.secrets.set : copy.secrets.missing}
            </Badge>
            <Button
              variant={secret.set ? 'secondary' : 'primary'}
              size="sm"
              disabled={locked}
              aria-label={secret.set
                ? copy.secrets.replaceLabel(secret.key)
                : copy.secrets.addLabel(secret.key)}
              onclick={() => (secret.set ? onSecret(plugin, secret.key) : addKey(secret.key))}
              >{secret.set ? copy.secrets.replace : copy.secrets.add}</Button
            >
          </li>
        {/each}
      </ul>
      {#if missingSecret}
        <p class="ib-plugin__note" data-testid="plugin-secret-note">
          {copy.secrets.note(title, provider !== undefined)}
        </p>
      {/if}
    </section>
  {/if}

  {#if inUse !== undefined || running}
    <section class="ib-plugin__section" data-testid="plugin-usage">
      <SectionHeading level={4} title={copy.sections.usage} />
      {#if inUse !== undefined}
        <p class="ib-plugin__in-use" data-testid="plugin-in-use">
          {inUse}
        </p>
      {:else}
        <p class="ib-plugin__note" data-testid="plugin-in-use">{copy.inUse.nothing(title)}</p>
      {/if}
    </section>
  {/if}
</article>

<style>
  .ib-plugin {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    min-width: 0;
    /* A readable line on a wide desktop: the pane can be wider than a line of text should be, so
       what it holds stops at 40rem (about 80 characters of body text at most), which is still wider
       than the 30rem a setting row needs to sit side by side. At 1280px and below the pane is the
       narrower one and this changes nothing. */
    max-inline-size: 40rem;
    /* The ListDetail pane already insets its content by the same amount on every side, so the
       detail adds none inline: its content box keeps 2rem more than the 30rem a setting row needs. */
    padding: var(--cinder-space-4) 0;
  }

  .ib-plugin__top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--cinder-space-3);
  }

  .ib-plugin__identity {
    flex: 1 1 14rem;
    min-width: 0;
  }

  .ib-plugin__controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-3);
  }

  .ib-plugin__name-row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--cinder-space-2);
  }

  .ib-plugin__name {
    margin: 0;
    font-size: var(--cinder-text-lg);
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .ib-plugin__version {
    color: var(--cinder-text-muted);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
  }

  .ib-plugin__always-on {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-plugin__description,
  .ib-plugin__note,
  .ib-plugin__holding,
  .ib-plugin__in-use {
    margin: 0;
  }

  .ib-plugin__description {
    margin-top: var(--cinder-space-1);
  }

  .ib-plugin__note {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-plugin__holding {
    color: var(--cinder-text-muted);
  }

  /* A label sits level with the first line of its value, not the middle of a value that wraps over
     several lines ("Panels" beside a list of seven). */
  .ib-plugin :global([data-cinder-variant='fields'] > *) {
    align-items: start;
  }

  .ib-plugin__section {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    min-width: 0;
  }

  .ib-plugin__secrets {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .ib-plugin__secret {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-3);
    padding: var(--cinder-space-2) 0;
  }

  .ib-plugin__secret-name {
    flex: 0 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  /* The row's one action sits at its inline end. */
  .ib-plugin__secret > :global(:last-child) {
    margin-inline-start: auto;
  }
</style>
