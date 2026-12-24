<script lang="ts" module>
  export const title = 'Starting a checkout from a comparison';
  export const description =
    'A tier that takes formAction draws a button in a form that posts, in the table and in the stacked layout.';
</script>

<script lang="ts">
  import { PricingComparison } from '@lostgradient/cinder';

  const tiers = [
    {
      id: 'starter',
      name: 'Starter',
      price: '$0',
      period: '/month',
      callToAction: { label: 'Start free', href: '/signup' },
    },
    {
      id: 'team',
      name: 'Team',
      price: '$29',
      period: '/month',
      featured: true,
      callToAction: {
        label: 'Choose Team',
        formAction: { action: '/checkout', fields: { plan: 'team' } },
      },
    },
  ];

  const groups = [
    {
      id: 'core',
      label: 'Core',
      features: [
        { id: 'projects', label: 'Projects', values: { starter: '3', team: 'Unlimited' } },
        { id: 'audit', label: 'Audit log', values: { team: true } },
      ],
    },
  ];
</script>

<PricingComparison caption="Feature comparison of the Starter and Team plans" {tiers} {groups} />
