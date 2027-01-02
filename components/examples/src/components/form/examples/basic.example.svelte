<script lang="ts" module>
  export const title = 'Basic form';
  export const description = 'Native form submission with Cinder controls.';
</script>

<script lang="ts">
  import { Button, Form, Input } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let nameId = $derived(`${mountIdPrefix ?? uid}-form-name`);
</script>

<Form onSubmit={() => undefined}>
  {#snippet children({ submitting })}
    <Input id={nameId} label="Name" value="" required disabled={submitting}>
      {#snippet leading()}{/snippet}
      {#snippet trailing()}{/snippet}
    </Input>
    <Button type="submit" variant="primary" loading={submitting}>Save</Button>
  {/snippet}
</Form>
