<script lang="ts">
  /**
   * The run page's message bar for a chat's run that is going: a "Send a message" field docked at the
   * bottom of the page, which the person uses to add something the agent reads at its next step
   * (`bureau.contexts.input`, steer delivery; COR-2424, row 06b). The page scrolls behind it. Cancel
   * run sits in the bar beside Send, at the inline end, and the header keeps only More (rows 06b,
   * 54l). A run that is waiting on a person, or is over, has no such bar: the question has its own
   * controls, and nothing is left to add to a run that ended.
   */
  import { Button, DockedActionBar, Input } from '@lostgradient/cinder';
  import { SendHorizontal } from '@lucide/svelte';
  import { createMutation } from '@tanstack/svelte-query';

  import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import { showFault, showToast } from '~/src/application/toast-host.svelte';
  import { sendContextInput } from '~/src/lib/bureau-client.ts';
  import type { TaskView } from '~/src/lib/bureau-tasks.ts';
  import { faultTreatment } from '~/src/lib/faults.ts';
  import RunCancel from './run-cancel.svelte';
  import { newMessageIdentifier } from './run-send-message.ts';

  interface RunSendMessageProps {
    /** The session the run is in, which the message is sent to. */
    contextId: string;
    runId: string;
    /** The run's task, whose Cancel run sits in the bar beside Send (rows 06b, 54l). */
    task?: TaskView | undefined;
  }

  let { contextId, runId, task = undefined }: RunSendMessageProps = $props();

  const copy = RUN_DETAIL_COPY.sendMessage;
  const placeholder = 'Add context the agent will see on its next step';
  // hidden-label-allowed: a docked bar keeps its field label available to assistive technology.
  const hiddenLabel = { labelVisible: false } as const;
  let text = $state('');
  // One identifier for each message written: sending it again after a failure that may have reached
  // the Bureau is the same input, and a new message after a success is a new one.
  let messageId = $state(newMessageIdentifier());

  const send = createMutation(() => ({
    mutationFn: (message: string) =>
      sendContextInput(contextId, { id: messageId, payload: message }),
    onSuccess: () => {
      text = '';
      attempted = undefined;
      messageId = newMessageIdentifier();
      showToast(copy.sent);
    },
    onError: (error: unknown) =>
      showFault({
        ...faultTreatment(error),
        message: `${copy.failed}. ${faultTreatment(error).message}`,
      }),
  }));

  const message = $derived(text.trim());

  // What the last attempt sent, kept while it may not have gone through: the same words are the
  // same input; other words are another one, which the Bureau would refuse under the old identifier.
  let attempted: string | undefined;

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (message === '' || send.isPending) return;
    if (attempted !== message) messageId = newMessageIdentifier();
    attempted = message;
    send.mutate(message);
  }
</script>

<!-- The form draws no box (`display: contents`): the bar is sticky, and a sticky box sticks only
     inside its parent's, so a form exactly the bar's height would hold it in the flow and never
     dock it to the bottom of the screen (row 06b). The run's page is its parent's box. -->
<form class="ib-run-send-message" data-testid="run-send-message" onsubmit={submit}>
  <DockedActionBar label={copy.label} variant="card">
    <div class="ib-run-send-message-field">
      <Input
        id={`run-send-message-${runId}`}
        class="ib-run-send-message-input"
        bind:value={text}
        label={copy.field}
        {...hiddenLabel}
        {placeholder}
        autocomplete="off"
      />
      <span class="ib-run-send-message-hint" aria-hidden="true" data-testid="run-message-hint">
        {placeholder}
      </span>
    </div>
    {#snippet actions()}
      <Button
        type="submit"
        variant="primary"
        label={copy.field}
        loading={send.isPending}
        disabled={message === ''}
      >
        {#snippet leadingIcon()}<SendHorizontal aria-hidden="true" size={16} />{/snippet}
      </Button>
      {#if task !== undefined}<RunCancel {task} />{/if}
    {/snippet}
  </DockedActionBar>
</form>

<style>
  .ib-run-send-message-field {
    display: contents;
  }

  .ib-run-send-message-hint {
    display: none;
  }

  /* Keep the native single-line field and its default form submission. In a narrow dock,
   * the visual placeholder can wrap over the same field without duplicating its accessible name. */
  @container (inline-size < 19rem) {
    .ib-run-send-message-field {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }

    .ib-run-send-message-field > :global(*) {
      grid-area: 1 / 1;
    }

    .ib-run-send-message-field :global(.ib-run-send-message-input) {
      block-size: 100%;
    }

    .ib-run-send-message-field :global(.ib-run-send-message-input::placeholder) {
      opacity: 0;
    }

    .ib-run-send-message-field:has(:global(.ib-run-send-message-input:placeholder-shown))
      .ib-run-send-message-hint {
      display: block;
      z-index: 1;
      align-self: center;
      padding: var(--cinder-space-1) calc(var(--cinder-space-3) + var(--cinder-border-width));
      color: var(--cinder-text-subtle);
      font-size: var(--cinder-text-sm);
      line-height: var(--cinder-leading-normal);
      pointer-events: none;
      overflow-wrap: anywhere;
    }
  }
</style>
