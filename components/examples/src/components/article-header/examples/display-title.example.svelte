<script lang="ts" module>
  export const title = 'Display title';
  export const description =
    'A title set far larger than the default: a fluid size, and the width property so the words are not held to the reading measure.';
</script>

<script lang="ts">
  import { ArticleHeader } from '@lostgradient/cinder';
</script>

<ArticleHeader
  headingLevel={2}
  eyebrow="Engineering"
  title="Shipping with confidence"
  description="The title grows with the header, while the standfirst keeps a width that is easy to read."
  date="2026-03-14"
  readingTime="8 min read"
  style="--cinder-article-header-title-font-size: clamp(2.125rem, calc(-0.244rem + 9.714cqi), 8.5rem); --cinder-article-header-title-max-inline-size: 100%;"
/>
