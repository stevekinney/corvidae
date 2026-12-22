<script lang="ts" module>
  export const title = 'Transcript: interrupted while a reading tool ran';
  export const description =
    'The run ended while Lookup order, a tool that only reads, was running. Its row shows "Interrupted, didn’t finish" in danger text with an error glyph, never a dot, and the status line says the call didn’t finish and nothing was changed, with a secondary Retry that sends the turn again.';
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
  import { Button, ToolCallRail } from '@lostgradient/cinder';

  const adapter: ChatAdapter = { sendMessage: async () => undefined };
  const request = appendUserMessage(
    createConversation({ id: 'transcript-interrupted-reads' }),
    'Please refund order 4471, it arrived damaged.',
  );
  let conversation = $state(request);
</script>

<div style="block-size: 30rem;">
  <Chat
    id="transcript-interrupted-reads"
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
              name: 'Lookup order',
              input: '4471',
              result: 'Interrupted, didn’t finish',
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
              'The reply stopped while Lookup order was running: the model provider dropped the connection. Lookup order didn’t finish and nothing was changed.',
          }}
        >
          {#snippet action()}
            {#if conversation.ids.length === request.ids.length}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onclick={() =>
                  (conversation = appendAssistantMessage(
                    request,
                    'Order 4471 was delivered Monday. The carrier flagged it as damaged.',
                  ))}>Retry</Button
              >
            {/if}
          {/snippet}
        </ChatNote>
      {/if}
    {/snippet}
  </Chat>
</div>
