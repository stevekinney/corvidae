<script lang="ts" module>
  export const title = 'Two tiers with text values';
  export const description =
    'Two plans whose cells mix text such as "5 GB" and "Unlimited" with included marks, with the caption drawn above the table.';
</script>

<script lang="ts">
  import { PricingComparison, Section } from '@lostgradient/cinder';

  const tiers = [
    {
      id: 'free',
      name: 'Free',
      price: '$0',
      period: '/month',
      callToAction: { label: 'Get started', href: '#free' },
    },
    {
      id: 'pro',
      name: 'Pro',
      price: '$12',
      period: '/month',
      callToAction: { label: 'Upgrade', href: '#pro' },
    },
  ];

  const groups = [
    {
      id: 'storage',
      label: 'Storage',
      features: [
        { id: 'space', label: 'Space', values: { free: '5 GB', pro: 'Unlimited' } },
        { id: 'seats', label: 'Seats', values: { free: '2 seats', pro: '20 seats' } },
        { id: 'versions', label: 'Version history', values: { free: false, pro: true } },
      ],
    },
    {
      id: 'help',
      label: 'Help',
      features: [
        { id: 'docs', label: 'Documentation', values: { free: true, pro: true } },
        { id: 'priority', label: 'Priority support', values: { pro: true } },
      ],
    },
  ];
</script>

<Section size="display" align="center" eyebrow="Plans" title="Free or Pro">
  <PricingComparison
    caption="What the Free and Pro plans include"
    captionVisible
    {tiers}
    {groups}
  />
</Section>
