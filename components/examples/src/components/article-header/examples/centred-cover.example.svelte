<script lang="ts" module>
  export const title = 'Centred with cover image';
  export const description =
    'A centred header with an eyebrow, a standfirst, a byline, three tags and a full-width cover picture with a caption.';
</script>

<script lang="ts">
  import { ArticleHeader, Container } from '@lostgradient/cinder';

  const cover = `data:image/svg+xml,${encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='1280' height='720'><rect width='1280' height='720' fill='#dfe6f5'/><circle cx='420' cy='360' r='200' fill='#4537c9' opacity='0.8'/><rect x='700' y='200' width='360' height='320' rx='32' fill='#2f9e6b' opacity='0.7'/></svg>",
  )}`;
</script>

<Container maxWidth="wide">
  <ArticleHeader
    headingLevel={2}
    eyebrow="Engineering"
    title="Shipping a design system in a week"
    description="What we cut, what we kept, and the three decisions that made the rest of the work easy."
    date="2026-03-14"
    readingTime="8 min read"
    author={{ name: 'Priya Raman', role: 'Staff engineer' }}
    tags={[
      { id: 'design-systems', label: 'Design systems', href: '#design-systems' },
      { id: 'process', label: 'Process', href: '#process' },
      { id: 'case-study', label: 'Case study' },
    ]}
    image={{
      src: cover,
      alt: 'Two overlapping shapes, a violet circle and a green rounded square',
      caption: 'The first two components we shipped, drawn to scale.',
    }}
  />
</Container>
