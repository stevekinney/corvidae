<script lang="ts" module>
  export const title = 'Divider with a button';
  export const description = 'A Button in the line for an inline action such as Add.';
</script>

<script lang="ts">
  import { Button, Divider } from '@lostgradient/cinder';
</script>

<div
  style="display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <span>Name: Ada Lovelace</span>
  <span>Email: ada@example.com</span>
  <Divider>
    {#snippet children()}
      <Button variant="secondary" size="sm" label="Add" />
    {/snippet}
  </Divider>
  <span>No members yet.</span>
</div>
