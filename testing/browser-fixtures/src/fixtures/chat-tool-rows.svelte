<script lang="ts">
  import {
    Chat,
    appendToolCall,
    appendToolResult,
    appendUserMessage,
    createConversation,
    type ChatAdapter,
  } from '@lostgradient/chat';

  // A restrained group with two finished steps, the first with an answer longer than its row, and
  // one that waits, which opens the group so every row is drawn. Two timed steps keep each row's
  // own time: a step that alone makes up the group's time does not repeat it.
  const lookedUp = appendToolResult(
    appendToolCall(
      appendUserMessage(createConversation({ id: 'tool-rows' }), 'Refund order-1001'),
      { id: 'lookup', name: 'lookup_order', arguments: { orderId: 'order-1001' } },
    ),
    { callId: 'lookup', outcome: 'success', content: 'ok' },
  );
  const noted = appendToolResult(
    appendToolCall(lookedUp, {
      id: 'note',
      name: 'add_note',
      arguments: { orderId: 'order-1001' },
    }),
    { callId: 'note', outcome: 'success', content: 'ok' },
  );
  const history = appendToolResult(
    appendToolCall(noted, {
      id: 'refund',
      name: 'issue_refund',
      arguments: { orderId: 'order-1001' },
    }),
    {
      callId: 'refund',
      outcome: 'action_required',
      content: null,
      action: {
        type: 'approval',
        message: 'Refund order order-1001?',
        risk: 'high',
        operation: { kind: 'command', command: 'issue_refund --order order-1001' },
        policyVersion: 'tool-rows-fixture',
        idempotencyKey: 'tool-rows-refund',
      },
    },
  );
  const adapter: ChatAdapter = {
    sendMessage: async () => undefined,
    resolveToolApproval: async () => undefined,
    describeToolCall: (call) =>
      call.name === 'lookup_order'
        ? { verb: 'Used', detail: 'Lookup order order-1001', tense: 'past' }
        : call.name === 'add_note'
          ? { verb: 'Used', detail: 'Add note', tense: 'past' }
          : { verb: 'Using', detail: 'Issue refund order-1001', tense: 'present' },
  };
</script>

<div class="frame">
  <Chat
    id="tool-rows"
    conversation={history}
    {adapter}
    toolCallHost={{
      restrained: true,
      facts: (callId) => {
        if (callId === 'lookup') {
          return {
            resultLine: 'Order ID order-1001, Status delivered, Total $42.00, Delivered Monday',
            durationMilliseconds: 800,
          };
        }
        return callId === 'note' ? { resultLine: 'Saved', durationMilliseconds: 300 } : undefined;
      },
    }}
  />
</div>

<style>
  .frame {
    block-size: calc(var(--cinder-space-16) * 10);
  }
</style>
