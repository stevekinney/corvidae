<script lang="ts" module>
  export const title = 'Plain list';
  export const description =
    'Four posts with no box around them, the date in a column of its own and the titles lined up.';
</script>

<script lang="ts">
  import { ArticleCard, Container, Grid } from '@lostgradient/cinder';
</script>

<Container maxWidth="prose">
  <Grid columns="minmax(0, 1fr)" gap="var(--cinder-space-8)">
    <ArticleCard
      layout="plain"
      headingLevel={2}
      href="#post"
      title="Shipping a design system in a week"
      excerpt="What we cut, what we kept, and the three decisions that made the rest easy."
      date="2026-03-14"
      readingTime="6 min read"
    />
    <ArticleCard
      layout="plain"
      headingLevel={2}
      href="#post"
      title="Why every release ships behind a switch"
      excerpt="A bad deploy should be one click from gone. Here is how we made that true."
      category="Process"
      date="2026-02-27"
    />
    <ArticleCard
      layout="plain"
      headingLevel={2}
      href="#post"
      title="Reading a dashboard at three in the morning"
      excerpt="Design notes on the incident view, and the words we removed to make it calmer."
      date="2026-02-09"
    />
    <ArticleCard
      layout="plain"
      headingLevel={2}
      href="#post"
      title="Release notes for January"
      excerpt="Everything that shipped that month, grouped by the part of the product it touches."
      date="2026-01-31"
    />
  </Grid>
</Container>
