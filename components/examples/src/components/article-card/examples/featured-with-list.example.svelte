<script lang="ts" module>
  export const title = 'Featured post with a list';
  export const description =
    'A featured card beside a column of horizontal cards; each lays itself out by its own width.';
</script>

<script lang="ts">
  import { ArticleCard, Container, Grid, Stack } from '@lostgradient/cinder';

  const cover = (hue: string, shape: string) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='360'><rect width='640' height='360' fill='${hue}'/>${shape}</svg>`,
    )}`;

  const featured = {
    src: cover('#8fa3dd', "<circle cx='320' cy='180' r='110' fill='#4537c9' opacity='0.8'/>"),
    alt: 'A large violet circle on a blue field',
    width: 640,
    height: 360,
  };

  const recent = [
    {
      title: 'Why every release ships behind a switch',
      date: '2026-02-27',
      readingTime: '4 min read',
      shape: "<rect x='220' y='120' width='200' height='120' rx='18' fill='#2f9e6b'/>",
      hue: '#8cc5a6',
    },
    {
      title: 'Reading a dashboard at three in the morning',
      date: '2026-02-09',
      readingTime: '8 min read',
      shape: "<path d='M140 250 L320 100 L500 250 Z' fill='#d9822b'/>",
      hue: '#e8bf95',
    },
    {
      title: 'What our status page learned from the incident',
      date: '2026-01-21',
      readingTime: '5 min read',
      shape: "<rect x='200' y='100' width='240' height='160' rx='80' fill='#d14343'/>",
      hue: '#e8a5a5',
    },
  ];
</script>

<Container maxWidth="wide" padded={false}>
  <Grid columns="repeat(auto-fit, minmax(min(26rem, 100%), 1fr))" gap="var(--cinder-space-6)">
    <ArticleCard
      layout="featured"
      headingLevel={2}
      href="#featured"
      title="Shipping a design system in a week"
      excerpt="What we cut, what we kept, and the three decisions that made the rest of the work easy. A field report from a team that had to ship before the launch, not after it."
      category="Engineering"
      date="2026-03-14"
      readingTime="6 min read"
      author={{ name: 'Priya Raman', role: 'Staff engineer' }}
      image={featured}
    />
    <!-- One stretched column: a card sizes by its own width, so a column left to its content has none. -->
    <Stack
      gap="var(--cinder-space-4)"
      style="block-size: 100%; display: grid; grid-template-columns: minmax(0, 1fr); grid-auto-rows: 1fr"
    >
      {#each recent as post (post.title)}
        <ArticleCard
          layout="horizontal"
          href="#post"
          title={post.title}
          date={post.date}
          readingTime={post.readingTime}
          image={{ src: cover(post.hue, post.shape), alt: '', width: 640, height: 360 }}
        />
      {/each}
    </Stack>
  </Grid>
</Container>
