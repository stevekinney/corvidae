<script lang="ts">
  import {
    ConversationTranscript,
    appendAssistantMessage,
    appendUserMessage,
    createConversation,
  } from '@lostgradient/chat';

  const conversation = appendAssistantMessage(
    appendUserMessage(createConversation({ id: 'sub-session' }), 'Inspect the delegated task'),
    'The delegated task is complete.',
  );
</script>

<ConversationTranscript {conversation} live label="Delegated task transcript" />
