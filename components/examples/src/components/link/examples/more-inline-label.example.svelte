<script lang="ts" module>
  export const title = 'More link with inline code';
  export const description =
    'A more label can contain inline elements such as code and preserves the spaces around them.';
</script>

<script lang="ts">
  import { Link } from '@lostgradient/cinder';
</script>

<Link href="/events/12" variant="more">Event <code>12</code> failed</Link>
