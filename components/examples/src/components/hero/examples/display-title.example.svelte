<script lang="ts" module>
  export const title = 'Display title';
  export const description =
    'A title set far larger than the default: a fluid size, and the width property so the words are not held to the reading measure.';
</script>

<script lang="ts">
  import { Button, Hero } from '@lostgradient/cinder';
</script>

<Hero
  headingLevel={2}
  title="Engineering that ships"
  description="The size follows the hero's width, so a phone and a wide screen each get a title that fits."
  style="--cinder-hero-title-font-size: clamp(2.125rem, calc(-0.244rem + 9.714cqi), 8.5rem); --cinder-hero-title-max-inline-size: 100%;"
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Read the archive</Button>
  {/snippet}
</Hero>
