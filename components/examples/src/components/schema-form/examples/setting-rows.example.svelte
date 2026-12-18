<script lang="ts" module>
  export const title = 'Setting rows';
  export const description =
    'Draw a plugin-style configuration schema as Settings rows, with the key beside each label.';
</script>

<script lang="ts">
  import { SchemaForm } from '@lostgradient/cinder';

  const schema = {
    type: 'object',
    properties: {
      searchAddress: {
        type: 'string',
        title: 'Search address',
        description: 'The service the search goes to.',
      },
      region: { type: 'string', enum: ['us', 'eu'], description: 'Where the work runs.' },
      blockedSites: {
        type: 'array',
        items: { type: 'string' },
        description: 'Sites that are never searched.',
      },
      includeSnippets: { type: 'boolean', description: 'Show an excerpt with each result.' },
      cacheMs: { type: 'number', description: 'How long a result is kept.' },
    },
    required: ['searchAddress'],
  };

  const outputSection = 'display: grid; gap: var(--cinder-space-2); min-inline-size: 0;';
  const outputHeading =
    'margin: 0; font-size: var(--cinder-text-xs); font-weight: var(--cinder-font-medium); color: var(--cinder-text-default);';
  const outputBlock =
    'margin: 0; padding: var(--cinder-space-3); overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--cinder-font-mono); font-size: var(--cinder-text-xs); background: var(--cinder-surface-inset); border-radius: var(--cinder-radius-md);';

  let submitted = $state('Nothing saved yet.');

  function handleSubmit(value: unknown) {
    submitted = JSON.stringify(value, null, 2);
  }
</script>

<div
  style="display: grid; gap: var(--cinder-space-6); max-inline-size: var(--cinder-content-width-reading);"
>
  <SchemaForm
    {schema}
    variant="setting-rows"
    value={{ searchAddress: 'https://search.example', cacheMs: 300000 }}
    submitLabel="Save configuration"
    onSubmit={handleSubmit}
  />

  <section style={outputSection}>
    <h3 style={outputHeading}>Last saved</h3>
    <pre style={outputBlock} role="status">{submitted}</pre>
  </section>
</div>
