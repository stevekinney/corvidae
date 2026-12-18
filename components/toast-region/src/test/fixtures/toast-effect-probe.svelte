<script lang="ts" module>
  /**
   * Test-only child component that calls `useToast().show` and `dismiss` from inside an `$effect`
   * the moment a button is pressed, the way a consumer opens a toast from an effect or attachment.
   * It must be a real component so `useToast()` finds the region's context.
   */
  export type ToastEffectProbeProps = {
    /** Called once the effect has opened and then dismissed its toast. */
    onDone: () => void;
  };
</script>

<script lang="ts">
  import { useToast } from '@lostgradient/foundation/utilities/use-toast.ts';

  let { onDone }: ToastEffectProbeProps = $props();
  const toast = useToast();
  let go = $state(false);

  $effect(() => {
    if (!go) return;
    const identifier = toast.show('Opened from an effect', { duration: 0 });
    toast.dismiss(identifier);
    toast.show('Still open', { duration: 0 });
    onDone();
  });
</script>

<button type="button" data-testid="open" onclick={() => (go = true)}>Open</button>
