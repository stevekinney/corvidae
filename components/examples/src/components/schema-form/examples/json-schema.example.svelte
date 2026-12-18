<script lang="ts" module>
  export const title = 'JSON Schema';
  export const description = 'Render and submit a payload from a JSON Schema object.';
</script>

<script lang="ts">
  import { SchemaForm } from '@lostgradient/cinder';

  const schema = {
    type: 'object',
    title: 'Schedule',
    properties: {
      name: { type: 'string', title: 'Name', minLength: 1 },
      retries: { type: 'integer', title: 'Retries', minimum: 0 },
      enabled: { type: 'boolean', title: 'Enabled' },
      cadence: { type: 'string', title: 'Cadence', enum: ['hourly', 'daily', 'weekly'] },
    },
    required: ['name', 'retries', 'enabled', 'cadence'],
  };

  // The output sections use the form's own label scale and wrap a long value inside the page, so a
  // pasted 200-character line never widens it.
  const outputSection = 'display: grid; gap: var(--cinder-space-2); min-inline-size: 0;';
  const outputHeading =
    'margin: 0; font-size: var(--cinder-text-xs); font-weight: var(--cinder-font-medium); color: var(--cinder-text-default);';
  const outputBlock =
    'margin: 0; padding: var(--cinder-space-3); overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--cinder-font-mono); font-size: var(--cinder-text-xs); background: var(--cinder-surface-inset); border-radius: var(--cinder-radius-md);';

  let draft = $state('No edits yet.');
  let submitted = $state('No payload submitted yet.');

  function handleDraftChange(value: unknown) {
    draft = JSON.stringify(value, null, 2);
  }

  function handleSubmit(value: unknown) {
    submitted = JSON.stringify(value, null, 2);
  }
</script>

<div
  style="display: grid; gap: var(--cinder-space-6); max-inline-size: var(--cinder-content-width-reading);"
>
  <SchemaForm
    {schema}
    name="payload"
    value={{ name: 'Refresh indexes', retries: 2, enabled: true, cadence: 'daily' }}
    submitLabel="Save schedule"
    onDraftChange={handleDraftChange}
    onSubmit={handleSubmit}
  />

  <section style={outputSection}>
    <h3 style={outputHeading}>Live draft</h3>
    <pre style={outputBlock}>{draft}</pre>
  </section>

  <section style={outputSection}>
    <h3 style={outputHeading}>Last valid submission</h3>
    <pre style={outputBlock} role="status">{submitted}</pre>
  </section>
</div>
