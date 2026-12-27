<script lang="ts" module>
  export const title = 'Link for a static page';
  export const description =
    'A link in a sentence, and one that opens a new tab and says so to a screen reader.';
</script>

<script lang="ts">
  import { Link } from '@lostgradient/cinder';
</script>

<p>
  Read the <Link href="/guide">guide</Link>, or
  <Link href="https://example.com" external>visit the official site</Link>.
</p>
