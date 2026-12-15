<script lang="ts" module>
  export const title = 'Beside a screenshot';
  export const description =
    'A start-aligned display Section over a two-column Grid: a compact run-in list in one column and a framed product screenshot in the other.';
</script>

<script lang="ts">
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import Rocket from '@lucide/svelte/icons/rocket';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import { FeatureList, Grid, Image, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'deploy',
      title: 'Push to deploy',
      description: 'Every merge to main ships behind a switch you can flip back.',
      icon: deploy,
    },
    {
      id: 'preview',
      title: 'Preview every branch',
      description: 'Reviewers open a live copy of the change before it merges.',
      icon: preview,
    },
    {
      id: 'rollback',
      title: 'Roll back in a second',
      description: 'Promote any earlier release without a rebuild.',
      icon: rollback,
    },
  ];

  const screen = `data:image/svg+xml,${encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='720' height='460'><rect width='720' height='460' fill='#ffffff'/><rect width='720' height='44' fill='#f1f2f5'/><circle cx='24' cy='22' r='6' fill='#d6d9e0'/><circle cx='44' cy='22' r='6' fill='#d6d9e0'/><circle cx='64' cy='22' r='6' fill='#d6d9e0'/><rect x='32' y='76' width='200' height='18' rx='4' fill='#2b2f3a'/><rect x='32' y='108' width='320' height='10' rx='4' fill='#c9ccd6'/><rect x='32' y='148' width='656' height='72' rx='8' fill='#eef0ff'/><rect x='52' y='170' width='140' height='12' rx='4' fill='#4f46e5'/><rect x='52' y='192' width='260' height='10' rx='4' fill='#9aa0f5'/><rect x='32' y='240' width='656' height='56' rx='8' fill='#f6f7f9'/><rect x='32' y='312' width='656' height='56' rx='8' fill='#f6f7f9'/><rect x='32' y='384' width='656' height='56' rx='8' fill='#f6f7f9'/></svg>",
  )}`;
</script>

{#snippet deploy()}<Rocket />{/snippet}
{#snippet preview()}<GitBranch />{/snippet}
{#snippet rollback()}<RotateCcw />{/snippet}

<Section
  size="display"
  eyebrow="Deploys"
  title="A faster way to get changes live"
  description="Ship from the branch you already have, and keep the way back one click away."
>
  <Grid
    columns="repeat(auto-fit, minmax(min(20rem, 100%), 1fr))"
    gap="var(--cinder-space-12)"
    style="align-items: center;"
  >
    <FeatureList {items} presentation="list" headingLevel={3} />
    <div
      style="padding: var(--cinder-space-2); border: var(--cinder-border-width) solid var(--cinder-border-muted); border-radius: var(--cinder-radius-lg); background: var(--cinder-surface-inset);"
    >
      <Image
        src={screen}
        alt="The deploys screen, with a list of recent releases and a rollback control."
        width={720}
        height={460}
      />
    </div>
  </Grid>
</Section>
