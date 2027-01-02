<script lang="ts">
  import { Container, PlanSummary } from '@lostgradient/cinder';
</script>

<section class="padding-block-10">
  <Container maxWidth="wide">
    <div class="plan-summary-fixture">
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
  </Container>
</section>

<style>
  .plan-summary-fixture {
    max-inline-size: var(--cinder-content-width-prose);
  }
</style>
