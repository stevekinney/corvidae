<script lang="ts" module>
  export const title = 'Full article page';
  export const description =
    'A whole article: the header above a Markdown body, both in one prose-width Container so they share a single measure.';
</script>

<script lang="ts">
  import { ArticleHeader, Container, Markdown } from '@lostgradient/cinder';

  const cover = `data:image/svg+xml,${encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720'><rect width='1280' height='720' fill='#f6ece3'/><path d='M240 560 L640 160 L1040 560 Z' fill='#d9822b' opacity='0.85'/></svg>",
  )}`;

  const body = `## What we cut

We started with forty components and shipped nine. The rest were not bad ideas; they were ideas we could not test in a week.

- Anything that needed a design review we could not schedule.
- Anything with more than two variants.
- Anything we could build by composing what was already there.

> A small system you can finish beats a large one you cannot.

## What we kept

Every component took its colours and spacing from tokens, so a later theme would not mean a rewrite.

\`\`\`ts
const button = { size: 'md' };
\`\`\`

## What we would do again

Write the usage example before the component. It is the cheapest review there is.`;
</script>

<Container maxWidth="prose" as="article">
  <ArticleHeader
    headingLevel={2}
    align="start"
    eyebrow="Engineering"
    title="Shipping a design system in a week"
    description="What we cut, what we kept, and the three decisions that made the rest of the work easy."
    date="2026-03-14"
    readingTime="8 min read"
    author={{ name: 'Priya Raman', role: 'Staff engineer' }}
    tags={[
      { id: 'design-systems', label: 'Design systems', href: '#design-systems' },
      { id: 'process', label: 'Process', href: '#process' },
    ]}
    image={{ src: cover, alt: 'An orange triangle on a pale orange field' }}
  />
  <Markdown content={body} />
</Container>
