<script lang="ts" module>
  export const title = 'Standalone link with a larger hit area';
  export const description =
    'Use touchTarget instead of padding a link that stands alone on one line in a table cell or description value. Leave it off for links that can wrap in prose. Use Button variant="link" for an action.';
</script>

<script lang="ts">
  import { Link } from '@lostgradient/cinder';
</script>

<Link href="/runs/12" touchTarget>Run 12</Link>
