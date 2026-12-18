<script lang="ts" module>
  export const title = 'Grid of cards';
  export const description =
    'A testimonials section: Section introduces one featured card across the full row, then six card testimonials beneath it.';
</script>

<script lang="ts">
  import { Grid, Section, Testimonial } from '@lostgradient/cinder';

  const quotes = [
    {
      quote: 'Deploys went from an event to a non-event.',
      author: { name: 'Amara Okafor', role: 'CTO, Brightline' },
    },
    {
      quote: 'Support answers in minutes, and the answer is usually right.',
      author: { name: 'Jonas Lind', role: 'Founder, Fjord Labs' },
    },
    {
      quote: 'We deleted three internal tools the week we adopted it.',
      author: { name: 'Hana Sato', role: 'Staff Engineer, Kiln' },
    },
    {
      quote: 'The only dashboard my whole team actually opens.',
      author: { name: 'Diego Morales', role: 'VP Product, Tessera' },
    },
    {
      quote: 'Rollbacks are boring now, which is exactly what I wanted.',
      author: { name: 'Ellen Park', role: 'SRE Lead, Halcyon' },
    },
    {
      quote: 'It paid for itself in the first incident.',
      author: { name: 'Tobias Reuter', role: 'Director of Engineering, Orbit' },
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="Testimonials"
  title="Teams that stopped worrying about deploys"
  description="Hear from the people who run it every day."
>
  <!-- 20rem cards: six of them divide into rows of three on a wide page, so no row is left with two. -->
  <Grid minItemWidth="20rem" gap="var(--cinder-space-6)">
    <div style="grid-column: 1 / -1;">
      <Testimonial
        surface="card"
        size="featured"
        align="center"
        rating={5}
        quote="We shipped to forty regions in a quarter without a single late night. It is the calmest our release process has ever been."
        author={{ name: 'Priya Raman', role: 'Head of Platform, Northwind' }}
      />
    </div>
    {#each quotes as item (item.author.name)}
      <Testimonial surface="card" quote={item.quote} author={item.author} />
    {/each}
  </Grid>
</Section>
