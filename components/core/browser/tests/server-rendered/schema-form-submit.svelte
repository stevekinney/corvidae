<!--
  `SchemaForm`s for `unhydrated-schema-form.playwright.ts` (COR-3672): server HTML that opens with no
  script, and that `hydrate-schema-form-submit.ts` hydrates in place. The second form draws no button
  of its own and has one field, so Enter would submit it with no help from a button. The last two
  hold one control of each native kind, for answers given before the script.
-->
<script lang="ts">
  import { SchemaForm } from '@lostgradient/cinder';

  const answers = {
    type: 'object',
    properties: { name: { type: 'string' }, seats: { type: 'integer' } },
  } as const;
  const lone = { type: 'object', properties: { note: { type: 'string' } } } as const;
  const kinds = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      token: { type: 'string', writeOnly: true },
      due: { type: 'string', format: 'date' },
      extra: {},
      count: { type: 'integer' },
      timeoutMs: { type: 'integer' },
      size: { type: 'string', enum: ['small', 'medium', 'large'] },
      agree: { type: 'boolean' },
    },
  } as const;
  const switches = { type: 'object', properties: { notify: { type: 'boolean' } } } as const;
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

<SchemaForm
  id="kinds"
  schema={kinds}
  value={{ title: 'seed', count: 1, timeoutMs: 60_000, size: 'small', agree: false }}
  name="payload"
  method="post"
  action="/server-rendered/schema-form-submit/save"
/>

<SchemaForm
  id="switches"
  variant="input"
  schema={switches}
  value={{ notify: true }}
  name="payload"
  method="post"
  action="/server-rendered/schema-form-submit/save"
/>
