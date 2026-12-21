<script lang="ts">
  import {
    ModelConnectionPicker,
    type ModelConnectionPresentation,
  } from '@lostgradient/model-connection-picker';

  // A hosted view for a member who only reads: no selection, no actions, its own words.
  const connections: ModelConnectionPresentation[] = [
    {
      id: 'deployment-openai',
      providerName: 'OpenAI',
      accountLabel: 'Production key',
      status: { kind: 'connected' },
      models: [{ id: 'production/gpt', label: 'GPT' }],
      actions: [{ id: 'manage', label: 'Manage' }],
    },
    {
      id: 'deployment-anthropic',
      providerName: 'Anthropic',
      accountLabel: 'Production key',
      status: { kind: 'disconnected' },
      statusDetail: 'Your operator has not added a key.',
      models: [],
    },
    {
      id: 'deployment-chatgpt',
      providerName: 'ChatGPT',
      accountLabel: 'Operator sign-in',
      status: { kind: 'pending' },
      models: [],
    },
    {
      id: 'deployment-gemini',
      providerName: 'Gemini',
      accountLabel: 'Research key',
      status: { kind: 'denied', reason: 'audience-mismatch' },
      statusDetail: 'This key is for another deployment.',
      models: [],
    },
    {
      id: 'deployment-router',
      providerName: 'OpenRouter',
      accountLabel: 'Shared key',
      status: { kind: 'refresh-failed', failure: 'quota-exhausted' },
      models: [{ id: 'shared/open', label: 'Open model' }],
    },
    {
      id: 'deployment-local',
      providerName: 'Local models',
      accountLabel: 'Worker pool',
      status: { kind: 'connected' },
      models: [],
    },
  ];
</script>

<div class="consumer">
  <ModelConnectionPicker
    label="Deployment model connections"
    {connections}
    selected={{ connectionId: 'deployment-openai', modelId: 'production/gpt' }}
    copy={{
      readOnly: 'Your role can view these models. Ask an administrator to change them.',
      noModels: 'No models are deployed here.',
    }}
  />
</div>

<style>
  .consumer {
    max-inline-size: 44rem;
    margin-inline: auto;
  }
</style>
