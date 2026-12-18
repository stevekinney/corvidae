<script lang="ts" module>
  export const title = 'Untrusted content';
  export const description =
    'With `images` and `links` off, each image renders as its alt text and each link as its text, so the content loads and navigates nothing.';
</script>

<script lang="ts">
  import { Markdown } from '@lostgradient/cinder';

  const content = `The next line contains a link and an image. Both are removed on purpose, so only their text remains:\n\nSee [the docs](https://example.com) and ![a chart](https://example.com/chart.png).`;
</script>

<Markdown {content} images={false} links={false} />
