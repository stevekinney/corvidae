<script lang="ts" module>
  export const title = 'Start-aligned';
  export const description =
    'A start-aligned header without a picture, as an h2 for an article inside a page that already has its own h1.';
</script>

<script lang="ts">
  import { ArticleHeader, Container } from '@lostgradient/cinder';
</script>

<Container maxWidth="prose">
  <ArticleHeader
    align="start"
    headingLevel={2}
    eyebrow="Process"
    title="Why every release ships behind a switch"
    description="A bad deploy should be one click from gone. Here is how we made that true."
    date="2026-02-27"
    readingTime="4 min read"
    author={{ name: 'Marcus Webb', role: 'Engineering manager' }}
  />
</Container>
