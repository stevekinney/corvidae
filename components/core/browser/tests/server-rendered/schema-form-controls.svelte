<!--
  One `SchemaForm` for each control one draws, for `unhydrated-schema-form-controls.playwright.ts`
  (COR-3672).
-->
<script lang="ts">
  import { Input, SchemaForm } from '@lostgradient/cinder';

  import {
    CONTROL_CASES,
    DATE_CASES,
    EMPTY_CASES,
    formSchema,
    formValue,
  } from './schema-form-controls-cases.ts';

  const secrets = { keys: [{ key: 'token', set: true }] };

  let bound = $state('');
  let controlled = $state('');
  let reports = $state<string[]>([]);
  let drafted = $state('');
</script>

<!-- Dates outside a form that enters them again: bound, controlled, controlled with a date already,
     and in a hosted form. -->
<Input id="bound-date" type="date" label="Bound" bind:value={bound} />
<output data-testid="bound">{bound}</output>
<Input
  id="controlled-date"
  type="date"
  label="Controlled"
  value={controlled}
  onValueChange={(next) => {
    controlled = next;
    reports = [...reports, next];
  }}
/>
<output data-testid="controlled">{reports.join(',')}</output>
<Input id="kept-date" type="date" label="Kept" value="2026-01-02" />
<SchemaForm
  id="hosted-date"
  hosted
  schema={{ type: 'object', properties: { v: { type: 'string', format: 'date' } } }}
  value={{}}
  onDraftChange={(draft) => (drafted = JSON.stringify(draft))}
/>
<output data-testid="hosted">{drafted}</output>

{#each [...CONTROL_CASES, ...EMPTY_CASES, ...DATE_CASES] as entry (entry.id)}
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
