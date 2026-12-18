<script lang="ts" module>
  export const title = 'Centred tile grid';
  export const description =
    'A centred display Section over a three-column grid, each feature with an accent tile icon and a learn-more link.';
</script>

<script lang="ts">
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import Lock from '@lucide/svelte/icons/lock';
  import Rocket from '@lucide/svelte/icons/rocket';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import ScrollText from '@lucide/svelte/icons/scroll-text';
  import Users from '@lucide/svelte/icons/users';
  import { FeatureList, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'deploy',
      title: 'Push to deploy',
      description: 'Every merge to main ships behind a switch, so releasing is never an event.',
      icon: deploy,
      href: '#deploy',
    },
    {
      id: 'preview',
      title: 'Preview every branch',
      description: 'Each pull request gets its own URL and its own data for reviewers to try.',
      icon: preview,
      href: '#preview',
    },
    {
      id: 'rollback',
      title: 'Roll back in a second',
      description:
        'Pick an earlier release and promote it. Nothing to rebuild, nothing to wait for.',
      icon: rollback,
      href: '#rollback',
    },
    {
      id: 'access',
      title: 'Roles and access',
      description:
        'Give each person exactly the projects they need, and take them away just as fast.',
      icon: access,
    },
    {
      id: 'audit',
      title: 'Audit trail',
      description: 'See who changed what and when, and export the record for your auditors.',
      icon: audit,
    },
    {
      id: 'secrets',
      title: 'Encrypted secrets',
      description:
        'Keep keys out of your repository, scoped per environment and rotated on demand.',
      icon: secrets,
    },
  ];
</script>

{#snippet deploy()}<Rocket />{/snippet}
{#snippet preview()}<GitBranch />{/snippet}
{#snippet rollback()}<RotateCcw />{/snippet}
{#snippet access()}<Users />{/snippet}
{#snippet audit()}<ScrollText />{/snippet}
{#snippet secrets()}<Lock />{/snippet}

<Section
  size="display"
  align="center"
  eyebrow="Features"
  title="Everything you need to ship with confidence"
  description="From the first commit to the hundredth release, the boring parts take care of themselves."
>
  <FeatureList {items} columns={3} headingLevel={3} />
</Section>
