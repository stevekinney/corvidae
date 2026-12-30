<!--
  One `SchemaForm` for each control one draws, for `unhydrated-schema-form-controls.playwright.ts`
  (COR-3672).
-->
<script lang="ts">
  import { SchemaForm } from '@lostgradient/cinder';

  import {
    CONTROL_CASES,
    EMPTY_CASES,
    formSchema,
    formValue,
  } from './schema-form-controls-cases.ts';

  const secrets = { keys: [{ key: 'token', set: true }] };
</script>

{#each [...CONTROL_CASES, ...EMPTY_CASES] as entry (entry.id)}
  <SchemaForm
    id={entry.id}
    schema={formSchema(entry)}
    value={formValue(entry)}
    variant={'variant' in entry ? entry.variant : 'default'}
    {secrets}
    name="payload"
    method="post"
    action="/server-rendered/schema-form-controls/save"
  />
{/each}
