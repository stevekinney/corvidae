<script lang="ts" module>
  export const title = 'Transcript: interrupted while a changing tool ran';
  export const description =
    'The run ended while Issue refund, a tool that changes things, was running. Its row shows "Interrupted, may have run" in danger text, and the status line says the call may have run and Retry goes back through the approval. It never says nothing was changed, so a refund cannot be issued twice.';
</script>

<script lang="ts">
  import {
    appendAssistantMessage,
    appendUserMessage,
    Chat,
    ChatNote,
    createConversation,
    type ChatAdapter,
  } from '@lostgradient/chat';
  import { Button, ConfirmDialog, ToolCallRail } from '@lostgradient/cinder';

  const adapter: ChatAdapter = { sendMessage: async () => undefined };
  const request = appendUserMessage(
    createConversation({ id: 'transcript-interrupted-changes' }),
    'Please refund order 4471, it arrived damaged.',
  );
  let conversation = $state(request);
  let confirming = $state(false);
</script>

<div style="block-size: 30rem;">
  <Chat
    id="transcript-interrupted-changes"
    {conversation}
    surfaceMode="transparent"
    variant="transcript"
    capabilities={{ editing: false }}
    composerPlaceholder="Message Tool runner…"
    {adapter}
  >
    {#snippet row(context, renderDefault)}
      {@render renderDefault()}
      {#if context.message.id === request.ids[0]}
        <ToolCallRail
          calls={[
            {
              id: 'call-1',
              name: 'Issue refund',
              input: '4471',
              result: 'Interrupted, may have run',
              duration: '1.2s',
              status: 'interrupted',
            },
          ]}
        />
        <ChatNote
          note={{
            kind: 'stopped',
            id: 'stopped',
            failed: true,
            reason:
              'The reply stopped while Issue refund was running: the model provider dropped the connection. Issue refund may have run. Check the order before retrying. Retry goes back through the approval.',
          }}
        >
          {#snippet action()}
            {#if conversation.ids.length === request.ids.length}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onclick={() => (confirming = true)}>Retry</Button
              >
            {/if}
          {/snippet}
        </ChatNote>
      {/if}
    {/snippet}
  </Chat>
</div>

<ConfirmDialog
  bind:open={confirming}
  title="Retry the refund for order 4471?"
  description="Check that the first refund did not go through before approving another attempt."
  confirmLabel="Approve retry"
  onConfirm={() => {
    confirming = false;
    conversation = appendAssistantMessage(
      request,
      'You approved another refund attempt for order 4471.',
    );
  }}
/>
