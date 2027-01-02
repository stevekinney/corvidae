<script lang="ts" module>
  export const title = 'Deployment check transcript';
  export const description =
    'A child conversation inside its parent turn, shown live and as history.';
</script>

<script lang="ts">
  import {
    appendAssistantMessage,
    appendUserMessage,
    ConversationTranscript,
    createConversation,
  } from '@lostgradient/chat';

  // Number messages in order and give the transcript a fixed time, rather than random ids and
  // the clock, so every render of this example, including the static export's, is identical.
  let messageCount = 0;
  const environment = {
    randomId: () => `message-${(messageCount += 1)}`,
    now: () => '2026-01-15T09:30:00.000Z',
  };

  const initialConversation = appendUserMessage(
    createConversation({ id: 'nested-example' }),
    'Inspect the deployment logs.',
    undefined,
    environment,
  );
  const conversation = appendAssistantMessage(
    initialConversation,
    'The deployment completed without errors.',
    undefined,
    environment,
  );
</script>

<ConversationTranscript {conversation} heading="Deployment check in progress" live />
<ConversationTranscript {conversation} heading="Completed deployment check" />
