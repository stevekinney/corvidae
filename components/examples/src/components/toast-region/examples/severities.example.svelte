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
    <p
      {@attach () => {
        // A region takes toasts once it has mounted, a moment after its children, so the first
        // call waits one microtask. The region is fixed to the viewport corner, so the toasts
        // appear there rather than in this paragraph.
        let cancelled = false;
        let identifiers: string[] = [];
        queueMicrotask(() => {
          if (cancelled) return;
          identifiers = [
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
        });
        return () => {
          cancelled = true;
          for (const identifier of identifiers) toast.dismiss(identifier);
        };
      }}
    >
      Four toasts are open in the corner of the page.
    </p>
  {/snippet}
</ToastRegion>
