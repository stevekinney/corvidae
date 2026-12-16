<script lang="ts" module>
  export const title = 'Every severity, already open';
  export const description =
    'One toast of each severity is open when the page loads, each with a dismiss button and the success and danger ones with an action, so the stack can be read without clicking anything. None has a timer.';
</script>

<script lang="ts">
  import { ToastRegion, useToast } from '@lostgradient/cinder';
</script>

<ToastRegion>
  {#snippet children()}
    {@const toast = useToast()}
    <div
      style="min-block-size: 16rem;"
      {@attach () => {
        const identifiers = [
          toast.show('A new version is available.', { variant: 'info', duration: 0 }),
          toast.show('Saved your changes.', {
            variant: 'success',
            duration: 0,
            action: { label: 'View', onAction: () => {} },
          }),
          toast.show('Your session expires in 5 minutes.', { variant: 'warning', duration: 0 }),
          toast.show('Couldn’t export memories', {
            variant: 'danger',
            duration: 0,
            action: { label: 'Try again', onAction: () => {} },
          }),
        ];
        return () => {
          for (const identifier of identifiers) toast.dismiss(identifier);
        };
      }}
    ></div>
  {/snippet}
</ToastRegion>
