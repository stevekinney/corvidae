<script lang="ts" module>
  export const title = 'Two by two with inline icons';
  export const description =
    'A two-column grid of four features, each with a small accent icon before its title.';
</script>

<script lang="ts">
  import Gauge from '@lucide/svelte/icons/gauge';
  import Globe from '@lucide/svelte/icons/globe';
  import Plug from '@lucide/svelte/icons/plug';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { FeatureList, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'fast',
      title: 'Fast by default',
      description: 'Pages are served from the edge, so the first byte is close to every visitor.',
      icon: fast,
    },
    {
      id: 'global',
      title: 'Global from day one',
      description: 'Twelve regions, picked automatically from where your traffic comes from.',
      icon: regions,
    },
    {
      id: 'secure',
      title: 'Secure by design',
      description: 'Certificates, headers and DDoS protection are on before you ask.',
      icon: secure,
    },
    {
      id: 'integrations',
      title: 'Works with your tools',
      description: 'Connect your repository, chat and monitoring in a few clicks.',
      icon: integrations,
    },
  ];
</script>

{#snippet fast()}<Gauge />{/snippet}
{#snippet regions()}<Globe />{/snippet}
{#snippet secure()}<ShieldCheck />{/snippet}
{#snippet integrations()}<Plug />{/snippet}

<Section size="display" align="center" eyebrow="Why us" title="Built for the long run">
  <FeatureList {items} columns={2} iconStyle="inline" headingLevel={3} />
</Section>
