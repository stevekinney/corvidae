<script lang="ts" module>
  export const title = 'With tool calls';
  export const description =
    'Tool results fold into the visible row with validated artifact metadata for opening a panel.';
</script>

<script lang="ts">
  import {
    Chat,
    appendMessages,
    appendUserMessage,
    createConversation,
    type ChatAdapter,
  } from '@lostgradient/chat';

  const adapter: ChatAdapter = {
    sendMessage: async () => {},
    describeToolCall: (_toolCall, result) => ({
      verb: result?.outcome === 'success' ? 'Checked' : 'Checking',
      tense: result?.outcome === 'success' ? 'past' : 'present',
      detail: 'the package exports',
      kind: 'search',
    }),
  };

  let conversation = $state(
    appendMessages(
      appendUserMessage(
        createConversation({ id: 'tool-call-chat' }),
        'Check whether the package has drift.',
      ),
      {
        role: 'tool-call',
        content: '',
        toolCall: {
          id: 'call-exports-check',
          name: 'exports_check',
          arguments: { package: '@lostgradient/cinder' },
        },
      },
      {
        role: 'tool-result',
        content: '',
        metadata: {
          'cinder:artifact': {
            type: 'code',
            content: '{\n  "status": "ok",\n  "drift": false\n}',
            language: 'json',
            title: 'Exports report',
          },
        },
        toolResult: {
          callId: 'call-exports-check',
          outcome: 'success',
          content: { status: 'ok', drift: false },
        },
      },
      {
        role: 'assistant',
        content: 'The exports map is current and the component subpaths are available.',
      },
    ),
  );
</script>

<div style="height: 34rem;">
  <Chat
    id="playground-tool-call-chat"
    {conversation}
    {adapter}
    capabilities={{ attachments: false }}
  />
</div>
