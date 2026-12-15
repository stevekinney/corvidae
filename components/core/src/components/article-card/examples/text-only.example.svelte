<script lang="ts" module>
  export const title = 'Without images';
  export const description =
    'Three cards with no image or author; the first has no link, so nothing in it is interactive.';
</script>

<script lang="ts">
  import { ArticleCard, Grid } from '@lostgradient/cinder';
</script>

<Grid columns="repeat(auto-fit, minmax(min(18rem, 100%), 1fr))" gap="var(--cinder-space-6)">
  <ArticleCard
    title="Release notes for March"
    excerpt="Everything that shipped this month, grouped by the part of the product it touches."
    category="Changelog"
    date="2026-03-31"
    readingTime="3 min read"
  />
  <ArticleCard
    href="#post"
    title="Why every release ships behind a switch"
    excerpt="A bad deploy should be one click from gone. Here is how we made that true."
    category="Process"
    date="2026-02-27"
    readingTime="4 min read"
  />
  <ArticleCard
    href="#post"
    title="Reading a dashboard at three in the morning"
    excerpt="Design notes on the incident view, and the words we removed to make it calmer."
    category="Design"
    date="2026-02-09"
    readingTime="8 min read"
  />
</Grid>
