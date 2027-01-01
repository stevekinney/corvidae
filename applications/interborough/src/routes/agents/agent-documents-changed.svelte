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
  import { Collapsible, ScrollArea, SourceDiffViewer } from '@lostgradient/cinder';

  import { AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
  import type { AgentDocument, AgentTextChange } from '~/src/lib/agent-definitions.ts';
  import { filePatches } from '~/src/routes/audit/audit-diff.ts';

  interface Props {
    /** The agent's identifier, which names its file. */
    id: string;
    /** The documents that changed. */
    documents: readonly AgentDocument[];
    /** How the agent's own file changed, or `null` when there is nothing of it to read. */
    file?: AgentTextChange | null;
  }

  let { id, documents, file = null }: Props = $props();

  const copy = AGENT_SETUP_COPY.file;
  const fileName = $derived(`${id}.md`);
  const patches = $derived(
    file?.lastSaved?.text == null ? [] : filePatches(fileName, file.lastSaved.text, file.text),
  );
  const fileLabel = $derived(
    patches.length === 0 || file?.lastSaved == null
      ? fileName
      : copy.change(fileName, file.lastSaved.revision),
  );
</script>

<!-- Scrolls from the keyboard too, and shows at its edge that more follows. -->
{#snippet whole(label: string, text: string)}
  <ScrollArea as="pre" class="ib-agent-documents-changed__text" maxHeight="16rem" {label}
    >{text}</ScrollArea
  >
{/snippet}

{#if file !== null}
  <section
    class="ib-agent-documents-changed"
    aria-label={copy.label}
    data-testid="agent-file-changed"
  >
    <Collapsible open trigger={fileLabel}>
      {#if patches.length === 0}
        {@render whole(AGENT_SETUP_COPY.documents.textOf(fileName), file.text)}
      {:else}
        <ScrollArea class="ib-agent-documents-changed__lines" maxHeight="16rem" label={copy.lines}>
          {#each patches as { patch, skipped }, index (index)}
            {#if index > 0}
              <p class="ib-agent-documents-changed__left-out">{copy.leftOut(skipped)}</p>
            {/if}
            <!-- Without a frame of its own, inside the section's, and with every line. -->
            <SourceDiffViewer
              {patch}
              variant="inline"
              expanded
              headers={false}
              lineNumbers={false}
              ariaLabel={copy.part(fileLabel, index + 1, patches.length)}
            />
          {/each}
        </ScrollArea>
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

  /* Said between the lines, as quiet as the context around them. */
  .ib-agent-documents-changed__left-out {
    margin-block: var(--cinder-space-2);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  /* The panel around it has the room at each side, so its own padding reaches into that. */
  .ib-agent-documents-changed :global(.ib-agent-documents-changed__text),
  .ib-agent-documents-changed :global(.ib-agent-documents-changed__lines) {
    margin: calc(-1 * var(--cinder-space-3));
  }

  .ib-agent-documents-changed :global(.ib-agent-documents-changed__text) {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
