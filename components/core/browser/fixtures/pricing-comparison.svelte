<script lang="ts">
  import { PricingComparison } from '@lostgradient/cinder';

  const tiers = [
    { id: 'starter', name: 'Starter', price: '$0', period: '/month' },
    { id: 'team', name: 'Team', price: '$29', period: '/month', featured: true },
  ];
  const groups = [
    {
      id: 'core',
      label: 'Core',
      features: [
        { id: 'projects', label: 'Projects', values: { starter: '3', team: 'Unlimited' } },
        { id: 'domains', label: 'Custom domains', values: { starter: false, team: true } },
      ],
    },
  ];
</script>

<div class="fixture">
  <PricingComparison caption="Feature comparison of the Starter and Team plans" {tiers} {groups} />
</div>

<style>
  .fixture {
    padding: var(--cinder-space-4);
  }
</style>
