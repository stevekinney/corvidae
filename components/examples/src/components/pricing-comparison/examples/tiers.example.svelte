<script lang="ts" module>
  export const title = 'Three tiers under a section intro';
  export const description =
    'A centred display Section over a comparison of three plans in two groups, with the middle plan featured and a call to action in each plan header.';
</script>

<script lang="ts">
  import { PricingComparison, Section } from '@lostgradient/cinder';

  const tiers = [
    {
      id: 'starter',
      name: 'Starter',
      price: '$0',
      period: '/month',
      description: 'For trying things out.',
      callToAction: { label: 'Start free', href: '#starter' },
    },
    {
      id: 'team',
      name: 'Team',
      price: '$29',
      period: '/month',
      description: 'For teams that ship together.',
      callToAction: { label: 'Start a trial', href: '#team' },
      featured: true,
    },
    {
      id: 'business',
      name: 'Business',
      price: '$99',
      period: '/month',
      description: 'For companies with compliance needs.',
      callToAction: { label: 'Talk to sales', href: '#business' },
    },
  ];

  const groups = [
    {
      id: 'core',
      label: 'Core',
      features: [
        {
          id: 'projects',
          label: 'Projects',
          values: { starter: '3', team: 'Unlimited', business: 'Unlimited' },
        },
        {
          id: 'domains',
          label: 'Custom domains',
          values: { starter: false, team: true, business: true },
        },
        {
          id: 'previews',
          label: 'Preview deployments',
          description: 'A URL for every branch and pull request.',
          values: { starter: false, team: true, business: true },
        },
      ],
    },
    {
      id: 'security',
      label: 'Security',
      features: [
        { id: 'sso', label: 'Single sign-on', values: { business: true } },
        { id: 'audit', label: 'Audit log', values: { team: true, business: true } },
        {
          id: 'sla',
          label: 'Uptime SLA',
          values: { starter: false, team: '99.9%', business: '99.99%' },
        },
      ],
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="Pricing"
  title="Compare plans"
  description="Every plan includes unlimited collaborators. Pick the one that fits how your team ships."
>
  <PricingComparison
    caption="Feature comparison of the Starter, Team and Business plans"
    {tiers}
    {groups}
    headingLevel={3}
  />
</Section>
