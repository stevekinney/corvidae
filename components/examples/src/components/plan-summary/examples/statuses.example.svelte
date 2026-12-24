<script lang="ts" module>
  export const title = 'Each status';
  export const description =
    'Ending, payment problem, processing and ended each say where the plan stands in words.';
</script>

<script lang="ts">
  import { Grid, PlanSummary } from '@lostgradient/cinder';

  const statuses = ['ending', 'payment-problem', 'processing', 'ended'] as const;
</script>

<Grid minColumnWidth="16rem">
  {#each statuses as status (status)}
    <PlanSummary
      plan={{
        name: 'Team',
        price: '$29 / month',
        status,
        date: '3 March 2027',
        features: ['Ten seats', 'Audit log'],
      }}
    />
  {/each}
</Grid>
