<script lang="ts">
  import { Container } from '@lostgradient/cinder';
  import {
    ModelConnectionPicker,
    type ModelConnectionPresentation,
    type ModelConnectionSelected,
  } from '@lostgradient/model-connection-picker';

  // The installed Models page: a person on their own computer, who can connect and choose. Every
  // account and model here is made up.
  const connections: ModelConnectionPresentation[] = [
    {
      id: 'connection-7f3a',
      providerName: 'OpenAI',
      accountLabel: 'work@example.com',
      status: { kind: 'connected' },
      models: [
        { id: 'work/gpt', label: 'GPT' },
        { id: 'work/gpt-mini', label: 'GPT mini' },
        { id: 'work/gpt-pro', label: 'GPT pro', unavailableReason: 'Turned off in Settings.' },
      ],
      actions: [
        { id: 'manage', label: 'Manage' },
        { id: 'sign-out', label: 'Sign out' },
      ],
    },
    {
      id: 'connection-91cc',
      providerName: 'OpenAI',
      accountLabel: 'personal@example.com',
      status: { kind: 'connected' },
      models: [
        { id: 'personal/gpt', label: 'GPT' },
        { id: 'personal/gpt-mini', label: 'GPT mini' },
      ],
      actions: [{ id: 'manage', label: 'Manage' }],
    },
    {
      id: 'connection-anthropic',
      providerName: 'Anthropic',
      accountLabel: 'No account yet',
      status: { kind: 'disconnected' },
      models: [],
      actions: [{ id: 'connect', label: 'Connect' }],
    },
    {
      id: 'connection-chatgpt',
      providerName: 'ChatGPT',
      accountLabel: 'ChatGPT plan',
      status: { kind: 'pending' },
      models: [],
      actions: [
        { id: 'reopen', label: 'Open the sign-in page again' },
        { id: 'cancel', label: 'Cancel' },
      ],
    },
    {
      id: 'connection-gemini',
      providerName: 'Gemini',
      accountLabel: 'team@example.com',
      status: { kind: 'denied', reason: 'not-granted' },
      models: [],
    },
    {
      id: 'connection-router',
      providerName: 'OpenRouter',
      accountLabel: 'router@example.com',
      status: { kind: 'refresh-failed', failure: 'unreachable' },
      models: [{ id: 'router/open', label: 'Open model' }],
      actions: [{ id: 'retry', label: 'Try again', primary: true }],
    },
    {
      id: 'connection-ollama',
      providerName: 'Ollama',
      accountLabel: 'This computer',
      status: { kind: 'connected' },
      models: [],
    },
    {
      id: 'connection-long',
      providerName: 'A provider with a remarkably long display name that has to wrap',
      accountLabel: 'averyveryveryveryveryveryveryveryverylongaccountname@example.com',
      status: { kind: 'disconnected', failure: 'reauthorize' },
      models: [
        {
          id: 'long/model',
          label: 'an-exceptionally-long-model-identifier-without-any-break-opportunities-2026',
        },
      ],
      actions: [{ id: 'sign-in', label: 'Sign in again', primary: true }],
    },
  ];

  let selected = $state<ModelConnectionSelected>({
    connectionId: 'connection-7f3a',
    modelId: 'work/retired',
    label: 'GPT classic',
  });
  let events = $state<string[]>([]);
</script>

<Container maxWidth="narrow" padded={false}>
  <ModelConnectionPicker
    label="Model connections"
    {connections}
    {selected}
    onSelect={(selection) => {
      selected = selection;
      events = [...events, `select ${selection.connectionId} ${selection.modelId}`];
    }}
    onAction={(connectionId, actionId) => {
      events = [...events, `action ${connectionId} ${actionId}`];
    }}
  />
  <output class="events" data-testid="events">{events.join('; ')}</output>
</Container>

<style>
  .events {
    display: block;
    margin-block-start: var(--cinder-space-4);
    overflow-wrap: anywhere;
  }
</style>
