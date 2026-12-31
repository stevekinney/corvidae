<!-- Forms that post to an address, so the suite can read the request the browser sends (COR-3666). -->
<script lang="ts">
  import { default as SchemaForm } from '@lostgradient/schema-form/components/schema-form/index.ts';

  const schema = {
    type: 'object',
    properties: { name: { type: 'string', title: 'Name', pattern: '^[A-Z]' } },
    required: ['name'],
  };
  const value = { name: 'Ada' };

  /** What the listener read on each submit, as SvelteKit's `enhance` would send it. */
  let listened = $state<string[]>([]);
  let called = $state<unknown[]>([]);
  let calledWithAction = $state<unknown[]>([]);
  let warmed = $state(false);

  function listen(form: HTMLElement) {
    const handle = (event: Event) => {
      event.preventDefault();
      const data = new FormData(form as HTMLFormElement, (event as SubmitEvent).submitter);
      listened = [...listened, String(data.get('payload'))];
    };
    form.addEventListener('submit', handle);
    return () => form.removeEventListener('submit', handle);
  }
</script>

<!-- Submitted first by each case, so the validator's library is loaded before the one measured. -->
<section id="native-warm">
  <SchemaForm
    {schema}
    {value}
    name="payload"
    onSubmit={() => {
      warmed = true;
    }}
  />
  <output>{warmed ? 'ready' : ''}</output>
</section>

<section id="native-both">
  <SchemaForm {schema} {value} name="payload" action="/native-post/both" method="post" />
</section>

<section id="native-action">
  <SchemaForm {schema} {value} name="payload" action="/native-post/action" />
</section>

<section id="native-method">
  <SchemaForm {schema} {value} name="payload" method="post" />
</section>

<section id="native-outside">
  <SchemaForm
    {schema}
    {value}
    name="payload"
    id="native-outside-form"
    action="/native-post/outside"
    method="post"
    submitVisible={false}
  />
  <button type="submit" form="native-outside-form" name="intent" value="publish">Publish</button>
</section>

<section id="native-listener">
  <SchemaForm
    {schema}
    {value}
    name="payload"
    action="/native-post/listener"
    method="post"
    {@attach listen}
  />
  <output>{JSON.stringify(listened)}</output>
</section>

<section id="native-callback">
  <SchemaForm
    {schema}
    {value}
    name="payload"
    onSubmit={(next) => {
      called = [...called, next];
    }}
  />
  <output>{JSON.stringify(called)}</output>
</section>

<section id="native-callback-action">
  <SchemaForm
    {schema}
    {value}
    name="payload"
    action="/native-post/callback"
    method="post"
    onSubmit={(next) => {
      calledWithAction = [...calledWithAction, next];
    }}
  />
  <output>{JSON.stringify(calledWithAction)}</output>
</section>
