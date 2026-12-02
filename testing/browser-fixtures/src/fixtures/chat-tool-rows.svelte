<script lang="ts">
  import {
    Chat,
    appendToolCall,
    appendToolResult,
    appendUserMessage,
    createConversation,
    type ChatAdapter,
  } from '@lostgradient/chat';

  // A restrained group with one finished step, whose answer is longer than its row, and one that
  // waits, which opens the group so both rows are drawn.
  const lookedUp = appendToolResult(
    appendToolCall(
      appendUserMessage(createConversation({ id: 'tool-rows' }), 'Refund order-1001'),
      { id: 'lookup', name: 'lookup_order', arguments: { orderId: 'order-1001' } },
    ),
    { callId: 'lookup', outcome: 'success', content: 'ok' },
  );
  const history = appendToolResult(
    appendToolCall(lookedUp, {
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
      facts: (callId) =>
        callId === 'lookup'
          ? {
              resultLine: 'Order ID order-1001, Status delivered, Total $42.00, Delivered Monday',
              durationMilliseconds: 800,
            }
          : undefined,
    }}
  />
</div>

<style>
  .frame {
    block-size: calc(var(--cinder-space-16) * 10);
  }
</style>
