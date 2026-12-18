<script lang="ts" module>
  export const title = 'Long title, no participants, custom actions';
  export const description =
    'A title longer than the header wraps to two lines, then ends in an ellipsis and carries its full text as a tooltip, a conversation with no participants draws no participant line, and the actions snippet adds a host button beside the built-in export menu.';
</script>

<script lang="ts">
  import {
    appendAssistantMessage,
    ChatConversationHeader,
    createConversation,
  } from '@lostgradient/chat';
  import { Button } from '@lostgradient/cinder';

  const conversation = appendAssistantMessage(
    createConversation({
      id: 'long-title',
      title:
        'Investigate why the nightly export of the billing ledger to the warehouse stopped after the schema change',
    }),
    'The export failed on the renamed column.',
  );
</script>

<ChatConversationHeader {conversation}>
  {#snippet actions()}
    <Button type="button" variant="secondary" size="sm" label="Archive" />
  {/snippet}
</ChatConversationHeader>
