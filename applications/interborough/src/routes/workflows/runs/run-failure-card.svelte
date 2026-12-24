<script lang="ts">
  /**
   * A failed run's card, with what the engine recorded under it. The card holds the answer a person
   * needs: one red heading with its mark, then the reason in the page's own text colour, from the
   * card's edge. The engine's message, its data and its stack are for an operator, so they sit
   * behind a disclosure on the page below, at the page's full width and never inside the red card.
   */
  import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
  import { Alert, CodeBlock, Collapsible, CopyButton } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';

  import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import { displayStack } from '~/src/lib/run-diagnostic-display.ts';
  import { errorParts } from '~/src/lib/run-error-parts.ts';

  interface RunFailureCardProps {
    heading: string;
    /** When the failure happened after the start, at the heading's end. */
    offset?: string | undefined;
    /** The engine's message and stack, as it recorded them. */
    errorStack?: string | undefined;
    children: Snippet;
    'data-testid'?: string;
    'data-run-failure'?: boolean;
  }

  let {
    heading,
    offset = undefined,
    errorStack = undefined,
    children,
    ...card
  }: RunFailureCardProps = $props();

  const copy = RUN_DETAIL_COPY.instance.inBlock;
  const parts = $derived(errorParts(errorStack ?? ''));
  const lead = $derived(parts[0]?.kind === 'message' ? parts[0].text : undefined);
  const rest = $derived(lead === undefined ? parts : parts.slice(1));
</script>

<div class="ib-run-failure">
  <Alert variant="danger" icon={false} class="weft-overview-tab__failure" {...card}>
    <p class="ib-run-failure__heading">
      <OctagonAlert class="ib-run-failure__mark" aria-hidden="true" />
      <span class="ib-run-failure__title">{heading}</span>
      {#if offset !== undefined}
        <span class="ib-run-failure__offset">{offset}</span>
      {/if}
    </p>
    <div class="ib-run-failure__body">
      {@render children()}
    </div>
  </Alert>
  {#if parts.length > 0}
    <Collapsible lazy variant="flat" trigger={copy.errorDetails}>
      <div
        class="ib-run-error"
        role="group"
        aria-label={copy.errorDetails}
        data-explanation="stack"
      >
        <!-- The copy control takes the whole record, so it sits beside its first words. -->
        <div class="ib-run-error__head">
          {#if lead !== undefined}<p class="ib-run-error__message"><code>{lead}</code></p>{/if}
          <CopyButton value={displayStack(errorStack ?? '')} label={copy.copyErrorDetails} />
        </div>
        {#each rest as part, index (index)}
          {#if part.kind === 'message'}
            <p class="ib-run-error__message"><code>{part.text}</code></p>
          {:else if part.kind === 'data'}
            <CodeBlock code={part.json} language="json" languageLabelVisible={false} wrap />
          {:else}
            <ol class="ib-run-error__frames">
              {#each part.frames as frame, place (place)}
                <li class="ib-run-error__frame">
                  {#if frame.name !== undefined}
                    <span class="ib-run-error__name">{frame.name}</span>
                  {/if}
                  <span class="ib-run-error__location" data-testid="stack-location"
                    >{frame.location}</span
                  >
                </li>
              {/each}
            </ol>
          {/if}
        {/each}
      </div>
    </Collapsible>
  {/if}
</div>

<style>
  .ib-run-failure,
  .ib-run-failure__body,
  .ib-run-error {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-inline-size: 0;
  }

  /* The inset of the Input and output cards below, so every card's text starts on one line. */
  .ib-run-failure > :global(.weft-overview-tab__failure) {
    padding-inline: var(--cinder-space-3);
  }

  .ib-run-failure__heading {
    display: flex;
    align-items: flex-start;
    gap: var(--cinder-space-2);
    margin: 0 0 var(--cinder-space-2);
    color: var(--cinder-status-danger-text);
    font-weight: var(--cinder-font-semibold);
  }

  /* One line tall, so the mark sits on the middle of the heading's first line. */
  .ib-run-failure__heading :global(.ib-run-failure__mark) {
    flex: none;
    inline-size: 1.125em;
    block-size: 1lh;
  }

  .ib-run-failure__title {
    flex: 1 1 auto;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .ib-run-failure__offset {
    flex: none;
    color: var(--cinder-text-muted);
    font-weight: var(--cinder-font-normal);
  }

  .ib-run-failure__body {
    color: var(--cinder-text-default);
  }

  .ib-run-error__head {
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    gap: var(--cinder-space-3);
  }

  .ib-run-error__head .ib-run-error__message {
    flex: 1 1 auto;
    min-inline-size: 0;
  }

  .ib-run-error__message {
    margin: 0;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
    overflow-wrap: anywhere;
    white-space: pre-line;
  }

  .ib-run-error__message code {
    font: inherit;
  }

  .ib-run-error__frames {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
  }

  /* The file follows its function where both fit, and sits under it where they don't. */
  .ib-run-error__frame {
    display: flex;
    flex-wrap: wrap;
    column-gap: var(--cinder-space-3);
  }

  .ib-run-error__name,
  .ib-run-error__location {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .ib-run-error__location {
    color: var(--cinder-text-muted);
  }
</style>
