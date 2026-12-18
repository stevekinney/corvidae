<script lang="ts" module>
  export const title = 'A full-page recovery';
  export const description =
    'A whole route or dialog body uses page placement to centre its message and quiet recovery actions.';
</script>

<script lang="ts">
  import { EmptyState } from '@lostgradient/cinder';
</script>

<EmptyState
  placement="page"
  kind="not-found"
  title="This run doesn’t exist"
  description="It may have been deleted. The address might also be mistyped."
  actions={[
    { label: 'Back to runs', href: '/runs', variant: 'secondary' },
    { label: 'Search everything', variant: 'secondary' },
  ]}
/>
