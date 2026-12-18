<script lang="ts" module>
  export const title = 'Identifiers in a stacked phone trail';
  export const description =
    'Set monospace on identifier items and use phoneLayout to place the back link above the current page below the phone breakpoint.';
</script>

<script lang="ts">
  import { Breadcrumbs } from '@lostgradient/cinder';
</script>

<Breadcrumbs
  phoneLayout="stacked"
  items={[
    { label: 'Runs', href: '/runs' },
    { label: 'workflow-4472', href: '/runs/workflow-4472', monospace: true },
    { label: 'run-9c10b3e2', monospace: true, popover: true },
  ]}
/>
