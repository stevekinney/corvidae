<script lang="ts" module>
  export const title = 'Split with a screenshot';
  export const description =
    'The copy beside a framed application screenshot; below 56rem of hero width the two stack, copy first.';
</script>

<script lang="ts">
  import { Button, Hero, Link } from '@lostgradient/cinder';

  const rows = [0, 1, 2, 3, 4]
    .map(
      (index) =>
        `<rect x='196' y='${64 + index * 40}' width='380' height='28' rx='4' fill='#eef0f4'/><circle cx='212' cy='${78 + index * 40}' r='5' fill='${index === 2 ? '#d14343' : '#2f9e6b'}'/>`,
    )
    .join('');
  const screen = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='600' height='300'><rect width='600' height='300' fill='#ffffff'/><rect width='172' height='300' fill='#f6f7f9'/><rect x='20' y='24' width='96' height='10' rx='5' fill='#4537c9'/><rect x='196' y='24' width='160' height='14' rx='7' fill='#1b2433'/>${rows}</svg>`,
  )}`;
</script>

<Hero
  headingLevel={2}
  layout="split"
  mediaFrame="framed"
  title="See every deploy at once"
  description="One screen for what shipped, where it went, and who can undo it."
>
  {#snippet actions()}
    <Button variant="primary">Start a project</Button>
    <Link href="#tour">Take the tour</Link>
  {/snippet}
  {#snippet media()}
    <img
      src={screen}
      width="600"
      height="300"
      alt="The deploys screen, listing five recent releases, one of them failed"
    />
  {/snippet}
</Hero>
