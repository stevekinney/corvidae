<script lang="ts">
  /**
   * What an agent waits for before it runs, and what to do about it (COR-3670), over its form in the
   * editor and over every tab of its page: the reason, the one or two places that put it right, and,
   * under the notice, the text of each reference document that changed. An agent on a Worker that has
   * to be saved by the person who paired it is saved from here in the editor. The words for a Worker
   * that isn't paired are the same for everybody, because they say nothing about whose it is.
   *
   * With nothing to wait for it still says that a document changed since the page read it, which is
   * why a save was refused, and draws nothing at all when neither holds.
   */
  import { Alert, Button, Link } from '@lostgradient/cinder';
  import { createQuery } from '@tanstack/svelte-query';

  import { AGENT_EDITOR_COPY, AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
  import {
    agentSetupNeeded,
    listAgentDefinitions,
    type AgentSetup,
  } from '~/src/lib/agent-definitions.ts';
  import { agentEditPath, agentPath, agentTabPath, pluginOfAgent } from '~/src/lib/agent-paths.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import AgentDocumentsChanged from './agent-documents-changed.svelte';
  import type { AgentDocuments } from './agent-documents.svelte.ts';

  interface Props {
    /** The agent's identifier. */
    id: string;
    /** What the agent waits for, or `undefined` when it can run. */
    setup: AgentSetup | undefined;
    /** The agent's reference documents as this page read them. */
    documents: AgentDocuments;
    /** Whether the page has just saved the agent, and it still waits. */
    saved?: boolean;
    /** Saves the form under the notice; left out where there is none, which links to the editor. */
    onSave?: (() => void) | undefined;
    /** Whether that save is in flight. */
    saving?: boolean;
    /** Whether the agent is saved from where the notice stands, so a document has to be read there. */
    saves?: boolean;
    /** Whether the notice stands on the agent's own Settings tab, which it then doesn't link to. */
    onSettings?: boolean;
  }

  let {
    id,
    setup,
    documents,
    saved = false,
    onSave,
    saving = false,
    saves = true,
    onSettings = false,
  }: Props = $props();

  const copy = AGENT_SETUP_COPY;
  /** A plugin's agent is not saved here at all: a copy of it is. */
  const shipped = $derived(pluginOfAgent(id) !== null);
  const kind = $derived(setup?.kind);
  const refusal = $derived(documents.refusal);
  /** A reader who can't save the agent, or doesn't here, has nothing to read first. */
  const changed = $derived(
    setup !== undefined || refusal !== null || (saves && !shipped)
      ? documents.changed.filter(({ text }) => setup !== undefined || text !== null)
      : [],
  );
  const awaited = $derived(setup?.helpers ?? []);
  // The names, and the only agents named: a helper this person may not see is in no list of theirs.
  const listed = createQuery(() => ({
    queryKey: queryKeys.agents.definitions(),
    queryFn: ({ signal }) => listAgentDefinitions({ signal }),
    enabled: awaited.length > 0,
    retry: false,
  }));
  /** The agents it waits for, by name, each with its own reason when it has one. */
  const helpers = $derived(
    awaited.flatMap((helper) => {
      const agent = listed.data?.find((candidate) => candidate.id === helper);
      if (agent === undefined) return [];
      const waits = agentSetupNeeded(agent);
      const reason = waits?.kind === 'helper' ? copy.helperOfHelper : waits?.message;
      return [{ id: agent.id, name: agent.name, reason }];
    }),
  );
  let notice = $state<HTMLElement>();
  // The save that was answered may be far below the notice.
  $effect(() => {
    if (saved || refusal !== null) notice?.scrollIntoView?.({ block: 'nearest' });
  });

  const heading = $derived.by(() => {
    if (setup === undefined) return refusal === null ? copy.documents.first : copy.documents.title;
    if (saved) return copy.savedTitle;
    return kind === 'codex' ? AGENT_EDITOR_COPY.codexSetup.title : copy.title;
  });

  /** The reason, what to do, and the documents to read first, as one paragraph. */
  const words = $derived.by((): string => {
    if (setup === undefined) return refusal ?? copy.documents.read(changed.map(({ path }) => path));
    const parts: string[] = [];
    if (kind === 'helper') parts.push(helpers.length > 0 ? copy.helpers : copy.helperUnnamed);
    else if (kind !== 'save') parts.push(setup.message);
    else if (shipped) parts.push(`${setup.message} ${copy.duplicate}`);
    else parts.push(helpers.length > 0 ? copy.saveForHelpers : copy.save);
    if (kind === 'pair' && !shipped) parts.push(copy.pair);
    if (kind === 'model' && !shipped) parts.push(copy.model);
    return parts.join(' ');
  });
  /** Which documents to read first, after the reason and the helpers it lists. */
  const reading = $derived(
    setup === undefined || changed.length === 0
      ? undefined
      : copy.documents.read(changed.map(({ path }) => path)),
  );

  const toSettings = $derived((kind === 'pair' || kind === 'model') && !shipped && !onSettings);
  const hasActions = $derived(
    (kind === 'save' && !shipped) ||
      kind === 'pair' ||
      kind === 'codex' ||
      kind === 'plugin' ||
      toSettings,
  );
</script>

{#snippet link(label: string, path: string)}
  <Button variant="secondary" size="sm" href={router.href(path)} {label} />
{/snippet}

{#snippet actions()}
  {#if kind === 'save' && onSave !== undefined}
    <Button
      data-changes
      type="button"
      variant="secondary"
      size="sm"
      loading={saving}
      onclick={onSave}
      label={copy.saveAction}
    />
  {:else if kind === 'save'}
    {@render link(copy.reviewAction, agentEditPath(id))}
  {:else if kind === 'codex'}
    {@render link(AGENT_EDITOR_COPY.codexSetup.action, '/settings/models')}
  {:else if kind === 'plugin'}
    {@render link(copy.pluginsAction, '/settings/plugins')}
  {:else if kind === 'pair'}
    {@render link(copy.workersAction, '/health/workers')}
  {/if}
  {#if toSettings}
    {@render link(copy.settingsAction, agentTabPath(id, 'settings'))}
  {/if}
{/snippet}

{#if setup !== undefined || changed.length > 0 || refusal !== null}
  <div class="ib-agent-setup" bind:this={notice}>
    <Alert
      variant="warning"
      {heading}
      data-testid="agent-setup"
      data-setup={kind ?? 'documents'}
      {...hasActions ? { actions } : {}}
    >
      {words}
      {#if helpers.length > 0}
        <ul class="ib-agent-setup__helpers" data-testid="agent-setup-helpers">
          {#each helpers as helper (helper.id)}
            <li>
              <Link href={router.href(agentPath(helper.id))}>{helper.name}</Link
              >{#if helper.reason !== undefined}:
                {helper.reason}{/if}
            </li>
          {/each}
        </ul>
      {/if}
      {reading}
    </Alert>
    <AgentDocumentsChanged documents={changed} />
  </div>
{/if}

<style>
  .ib-agent-setup {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
  }

  .ib-agent-setup__helpers {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    margin-block: var(--cinder-space-1);
    padding-inline-start: var(--cinder-space-4);
  }
</style>
