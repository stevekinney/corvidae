<script lang="ts" module>
  export const title = 'Blog grid';
  export const description =
    "A display Section introduces three stacked cards in an auto-fit grid; each title is the card's one link and its hit area covers the card.";
</script>

<script lang="ts">
  import { ArticleCard, Grid, Section } from '@lostgradient/cinder';

  const cover = (hue: string, shape: string) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='360'><rect width='640' height='360' fill='${hue}'/>${shape}</svg>`,
    )}`;

  const posts = [
    {
      title: 'Shipping a design system in a week',
      excerpt:
        'What we cut, what we kept, and the three decisions that made the rest of the work easy.',
      category: 'Engineering',
      date: '2026-03-14',
      readingTime: '6 min read',
      author: { name: 'Priya Raman', role: 'Staff engineer' },
      image: {
        src: cover('#dfe6f5', "<circle cx='320' cy='180' r='96' fill='#4537c9' opacity='0.8'/>"),
        alt: 'A large violet circle on a pale blue field',
        width: 640,
        height: 360,
      },
    },
    {
      title: 'Why every release ships behind a switch',
      excerpt: 'A bad deploy should be one click from gone. Here is how we made that true.',
      category: 'Process',
      date: '2026-02-27',
      readingTime: '4 min read',
      author: { name: 'Marcus Webb', role: 'Engineering manager' },
      image: {
        src: cover(
          '#e7f3ec',
          "<rect x='200' y='110' width='240' height='140' rx='20' fill='#2f9e6b'/>",
        ),
        alt: 'A green rounded rectangle on a pale green field',
        width: 640,
        height: 360,
      },
    },
    {
      title: 'Reading a dashboard at three in the morning',
      excerpt: 'Design notes on the incident view, and the words we removed to make it calmer.',
      category: 'Design',
      date: '2026-02-09',
      readingTime: '8 min read',
      author: { name: 'Hana Sato', role: 'Product designer' },
      image: {
        src: cover('#f6ece3', "<path d='M120 260 L320 90 L520 260 Z' fill='#d9822b'/>"),
        alt: 'An orange triangle on a pale orange field',
        width: 640,
        height: 360,
      },
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="Blog"
  title="Latest from the blog"
  description="Notes from the people who build and run it."
>
  <Grid columns="repeat(auto-fit, minmax(min(18rem, 100%), 1fr))" gap="var(--cinder-space-6)">
    {#each posts as post (post.title)}
      <ArticleCard {...post} href="#post" />
    {/each}
  </Grid>
</Section>
