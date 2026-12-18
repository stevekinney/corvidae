<script lang="ts" module>
  export const title = 'All four variants';
  export const description =
    'info, success, and warning route to the polite (status) region; danger routes to the assertive (alert) region. The triggers share one neutral style so they are not mistaken for status chips.';
</script>

<script lang="ts">
  import { Button, ToastRegion, useToast } from '@lostgradient/cinder';
</script>

<ToastRegion>
  {#snippet children()}
    {@const toast = useToast()}
    <div class="example-preview-row">
      <Button
        variant="secondary"
        label="Show info"
        onclick={() => toast.show('A new version is available.', { variant: 'info' })}
      />
      <Button
        variant="secondary"
        label="Show success"
        onclick={() => toast.show('Saved your changes.', { variant: 'success' })}
      />
      <Button
        variant="secondary"
        label="Show warning"
        onclick={() => toast.show('Your session expires in 5 minutes.', { variant: 'warning' })}
      />
      <Button
        variant="secondary"
        label="Show danger"
        onclick={() => toast.show('Failed to save your changes.', { variant: 'danger' })}
      />
    </div>
  {/snippet}
</ToastRegion>
