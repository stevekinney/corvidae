<!--
  `SchemaForm`s for `unhydrated-schema-form.playwright.ts` (COR-3672): server HTML that opens with no
  script, and that `hydrate-schema-form-submit.ts` hydrates in place. The second form draws no button
  of its own and has one field, so Enter would submit it with no help from a button.
-->
<script lang="ts">
  import { SchemaForm } from '@lostgradient/cinder';

  const answers = {
    type: 'object',
    properties: { name: { type: 'string' }, seats: { type: 'integer' } },
  } as const;
  const lone = { type: 'object', properties: { note: { type: 'string' } } } as const;
</script>

<SchemaForm
  id="answers"
  schema={answers}
  name="payload"
  method="post"
  action="/server-rendered/schema-form-submit/save"
/>

<SchemaForm
  id="lone"
  schema={lone}
  name="payload"
  submitVisible={false}
  method="post"
  action="/server-rendered/schema-form-submit/save"
/>
