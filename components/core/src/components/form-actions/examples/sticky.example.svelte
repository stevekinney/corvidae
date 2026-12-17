<script lang="ts" module>
  export const title = 'Sticky bar on a long form';
  export const description =
    'sticky keeps the bar at the bottom of the nearest scrolling container, so the only Save is in reach however long the form gets: the summary "Not saved yet", then Cancel, then Save.';
</script>

<script lang="ts">
  import { Button, Form, FormActions, FormField, Input } from '@lostgradient/cinder';

  const fields = [
    'Name',
    'Description',
    'Model',
    'Instructions',
    'Tools',
    'Skills',
    'Memory',
    'Schedule',
  ];
</script>

<!-- The scroller is tall enough that the bar covers only the part of a field it scrolls under,
     and the bar spans the frame's full width: the fields carry the padding, not the frame. -->
<div
  style="max-block-size: 28rem; max-inline-size: 32rem; overflow: auto; border: var(--cinder-border-width) solid var(--cinder-border);"
>
  <Form onSubmit={() => {}} novalidate>
    <!-- Fields stacked in a bare div have no gap of their own (Form spaces only its direct
         children), so the stack is a grid with the same step Form uses. -->
    <div
      style="display: grid; gap: var(--cinder-space-4); padding: var(--cinder-space-3) var(--cinder-space-3) var(--cinder-space-4);"
    >
      {#each fields as field (field)}
        <FormField label={field} id={`sticky-${field.toLowerCase()}`}>
          <Input id={`sticky-${field.toLowerCase()}`} value="" />
        </FormField>
      {/each}
    </div>
    <FormActions sticky label="New agent" style="padding-inline: var(--cinder-space-3);">
      {#snippet summary()}Not saved yet{/snippet}
      {#snippet end()}
        <Button variant="secondary">Cancel</Button>
        <Button type="submit" variant="primary">Save</Button>
      {/snippet}
    </FormActions>
  </Form>
</div>
