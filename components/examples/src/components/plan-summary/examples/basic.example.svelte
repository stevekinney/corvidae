<script lang="ts" module>
  export const title = 'Current plan';
  export const description =
    'The plan a person is on, what it includes and a button that posts to a billing portal.';
</script>

<script lang="ts">
  import { PlanSummary } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 24rem;">
  <PlanSummary
    plan={{
      name: 'Team',
      price: '$29 / month',
      status: 'active',
      date: '3 March 2027',
      features: ['Ten seats', 'Audit log', 'Email support'],
    }}
    manageAction={{ action: '/billing/portal' }}
  />
</div>
