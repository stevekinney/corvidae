<script lang="ts">
  /**
   * The text of each reference document that changed (COR-3670), for whoever is about to save the
   * agent: a save answers for what its documents say. The notice above names them; the texts stand
   * below it, because the notice is read out whole. Each is open, and closes under its own path.
   *
   * Before them stands the agent's own file where it was changed outside Interborough (COR-3736): the
   * lines that changed since a person last saved it here, or all of it when there is nothing to
   * compare it with.
   */
  import { Collapsible, SourceDiffViewer } from '@lostgradient/cinder';

  import { AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
  import type { AgentDocument, AgentTextChange } from '~/src/lib/agent-definitions.ts';
  import { instructionPatch } from '~/src/routes/audit/audit-diff.ts';

  interface Props {
    /** The documents that changed. */
    documents: readonly AgentDocument[];
    /** How the agent's own file changed, or `null` when there is nothing of it to read. */
    file?: AgentTextChange | null;
  }

  let { documents, file = null }: Props = $props();

  const copy = AGENT_SETUP_COPY.file;
  const patch = $derived(
    file?.lastSaved?.text == null ? undefined : instructionPatch(file.lastSaved.text, file.text),
  );
  const fileLabel = $derived(
    patch === undefined || file?.lastSaved == null
      ? copy.whole
      : copy.change(file.lastSaved.revision),
  );
</script>

<!-- Focusable, so a long text scrolls from the keyboard too. -->
{#snippet whole(label: string, text: string)}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <pre
    class="ib-agent-documents-changed__text"
    role="region"
    tabindex="0"
    aria-label={label}>{text}</pre>
{/snippet}

{#if file !== null}
  <section
    class="ib-agent-documents-changed"
    aria-label={copy.label}
    data-testid="agent-file-changed"
  >
    <Collapsible open trigger={fileLabel}>
      {#if patch === undefined}
        {@render whole(copy.text, file.text)}
      {:else}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div
          class="ib-agent-documents-changed__change"
          role="group"
          tabindex="0"
          aria-label={copy.lines}
        >
          <!-- Without a frame of its own, inside the section's, and with every line. -->
          <SourceDiffViewer
            {patch}
            variant="inline"
            expanded
            headers={false}
            lineNumbers={false}
            ariaLabel={copy.lines}
          />
        </div>
      {/if}
    </Collapsible>
  </section>
{/if}

{#if documents.length > 0}
  <section
    class="ib-agent-documents-changed"
    aria-label={AGENT_SETUP_COPY.documents.label}
    data-testid="agent-documents-changed"
  >
    {#each documents as document (document.path)}
      <Collapsible open trigger={document.path}>
        {#if document.text === null}
          <p class="ib-agent-documents-changed__none">{AGENT_SETUP_COPY.documents.unreadable}</p>
        {:else}
          {@render whole(AGENT_SETUP_COPY.documents.textOf(document.path), document.text)}
        {/if}
      </Collapsible>
    {/each}
  </section>
{/if}

<style>
  .ib-agent-documents-changed {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    max-inline-size: 48rem;
  }

  .ib-agent-documents-changed__none {
    margin: 0;
  }

  .ib-agent-documents-changed__change,
  .ib-agent-documents-changed__text {
    max-block-size: 16rem;
    overflow: auto;
  }

  .ib-agent-documents-changed__text {
    margin: 0;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
