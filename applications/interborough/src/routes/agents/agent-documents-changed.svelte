<script lang="ts">
  /**
   * The text of each reference document that changed (COR-3670), for whoever is about to save the
   * agent: a save answers for what its documents say. The notice above names them; the texts stand
   * below it, because the notice is read out whole. Each is open, and closes under its own path.
   */
  import { Collapsible } from '@lostgradient/cinder';

  import { AGENT_SETUP_COPY } from '~/src/application/copy/agents.ts';
  import type { AgentDocument } from '~/src/lib/agent-definitions.ts';

  interface Props {
    /** The documents that changed. */
    documents: readonly AgentDocument[];
  }

  let { documents }: Props = $props();
</script>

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
          <!-- Focusable, so a long text scrolls from the keyboard too. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <pre
            class="ib-agent-documents-changed__text"
            role="region"
            tabindex="0"
            aria-label={AGENT_SETUP_COPY.documents.textOf(document.path)}>{document.text}</pre>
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

  .ib-agent-documents-changed__text {
    margin: 0;
    max-block-size: 16rem;
    overflow: auto;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
