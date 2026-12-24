<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import Clock from '@lucide/svelte/icons/clock';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import Minus from '@lucide/svelte/icons/minus';
  import X from '@lucide/svelte/icons/x';
  import type { GanttBarStatus } from '../chart.types.ts';

  let { status }: { status: GanttBarStatus } = $props();

  // The running spinner is drawn still: its status is in words wherever it matters.
  const icons = {
    pending: Clock,
    running: LoaderCircle,
    succeeded: Check,
    failed: X,
    skipped: Minus,
  };
  const Icon = $derived(icons[status]);
</script>

<Icon class="cinder-gantt-chart__icon" data-cinder-status={status} aria-hidden="true" />
