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
  import { Alert, Button } from '@lostgradient/cinder';

  import { AGENT_EDITOR_COPY, AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
  import type { AgentSetup } from '~/src/lib/agent-definitions.ts';
  import { agentEditPath, agentTabPath, pluginOfAgent } from '~/src/lib/agent-paths.ts';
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
    onSettings = false,
  }: Props = $props();

  const copy = AGENT_SETUP_COPY;
  /** A plugin's agent is not saved here at all: a copy of it is. */
  const shipped = $derived(pluginOfAgent(id) !== null);
  const kind = $derived(setup?.kind);
  const changed = $derived(documents.changed);
  const refusal = $derived(documents.refusal);
  let notice = $state<HTMLElement>();
  // The save that was answered may be far below the notice.
  $effect(() => {
    if (saved || refusal !== null) notice?.scrollIntoView?.({ block: 'nearest' });
  });

  const heading = $derived.by(() => {
    if (setup === undefined) return copy.documents.title;
    if (saved) return copy.savedTitle;
    return kind === 'codex' ? AGENT_EDITOR_COPY.codexSetup.title : copy.title;
  });

  /** The reason, what to do, and the documents to read first, as one paragraph. */
  const words = $derived.by((): string => {
    if (setup === undefined) return refusal ?? copy.documents.read(changed.map(({ path }) => path));
    const parts: string[] = [];
    if (kind === 'save') parts.push(shipped ? `${setup.message} ${copy.duplicate}` : copy.save);
    else parts.push(setup.message);
    if (kind === 'pair' && !shipped) parts.push(copy.pair);
    if (kind === 'model' && !shipped) parts.push(copy.model);
    if (changed.length > 0) parts.push(copy.documents.read(changed.map(({ path }) => path)));
    return parts.join(' ');
  });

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
</style>
