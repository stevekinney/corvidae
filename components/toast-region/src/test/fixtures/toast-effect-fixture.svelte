<script lang="ts" module>
  /** Props for the test-only fixture that opens toasts from an effect. */
  export type ToastEffectFixtureProps = {
    /** Called once the effect has opened its toasts. */
    onDone: () => void;
  };
</script>

<script lang="ts">
  import ToastRegion from '../../components/toast-region/toast-region.svelte';
  import ToastEffectProbe from './toast-effect-probe.svelte';

  let { onDone }: ToastEffectFixtureProps = $props();
</script>

<ToastRegion>
  <ToastEffectProbe {onDone} />
</ToastRegion>
