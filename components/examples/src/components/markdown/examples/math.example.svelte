<script lang="ts" module>
  export const title = 'Equations';
  export const description =
    'With `math`, the math renderer loads after first paint and `$$…$$` renders as KaTeX; the raw text shows, with its line breaks, until it lands.';
</script>

<script lang="ts">
  import { Markdown } from '@lostgradient/cinder';

  const content = `The area is:\n\n$$a = \\pi r^2$$`;
</script>

<Markdown {content} math />
