<script lang="ts">
  import { Button, Form, Input } from '@lostgradient/cinder';

  const showSaving = new URLSearchParams(globalThis.location.search).has('saving');
  let saving = $state(false);
  let submissions = $state(0);

  function save(event: SubmitEvent): void {
    event.preventDefault();
    submissions += 1;
    saving = true;
  }
</script>

{#if showSaving}
  <!-- A plain form, so nothing but the button stops a second submit while the first one runs. -->
  <form data-testid="saving-form" data-submissions={submissions} onsubmit={save}>
    <Input id="form-task" label="Task" value="Water the plants" />
    <Button type="submit" label="Save" loading={saving} loadingStatus="Saving" />
  </form>
  <button type="button" data-testid="finish-saving" onclick={() => (saving = false)}>Finish</button>
{:else}
  <Form onSubmit={() => undefined}>
    {#snippet children({ submitting })}
      <Input id="form-name" label="Name" value="Ada Lovelace" disabled={submitting} />
      <Button type="submit" disabled={submitting}>Save</Button>
    {/snippet}
  </Form>
{/if}
