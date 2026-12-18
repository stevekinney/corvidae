<script lang="ts" module>
  export const title = 'Backdrop';
  export const description =
    'A decorative image fills the hero behind a scrim in the page colour, so the copy keeps its contrast.';
</script>

<script lang="ts">
  import { Button, Hero } from '@lostgradient/cinder';

  const photo = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='800' height='400'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#4537c9'/><stop offset='1' stop-color='#2f9e6b'/></linearGradient></defs><rect width='800' height='400' fill='url(#g)'/><circle cx='620' cy='90' r='140' fill='#ffffff' fill-opacity='0.25'/><circle cx='160' cy='340' r='180' fill='#1b2433' fill-opacity='0.25'/></svg>`,
  )}`;
</script>

<Hero
  headingLevel={2}
  layout="backdrop"
  title="Built by the people who run it"
  description="A small team that has carried the pager for a decade, writing the tools they wanted."
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Meet the team</Button>
  {/snippet}
  {#snippet media()}
    <img src={photo} alt="" />
  {/snippet}
</Hero>
