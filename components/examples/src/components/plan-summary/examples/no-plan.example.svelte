<script lang="ts" module>
  export const title = 'No plan';
  export const description =
    'With no plan it is an empty state, with a call to action when passed.';
</script>

<script lang="ts">
  import { PlanSummary } from '@lostgradient/cinder';
</script>

<PlanSummary emptyCallToAction={{ label: 'Choose a plan', href: '/pricing' }} />
