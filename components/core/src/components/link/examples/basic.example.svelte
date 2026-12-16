<script lang="ts" module>
  export const title = 'Link';
  export const description =
    'Inline text link. It is underlined by default, because colour alone does not mark a link, with a colour variant and a disabled state.';
</script>

<script lang="ts">
  import { Link } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: var(--cinder-space-4);">
  <p>
    Read the
    <Link href="/docs">documentation</Link>
    for more details, or visit the
    <Link href="https://example.com" external>official site</Link>.
  </p>

  <ul
    style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem;"
  >
    <li><Link href="/pricing">Pricing</Link></li>
    <li><Link href="/pricing" color="inherit">Inherits text color</Link></li>
    <li><Link href="/pricing" disabled>Disabled link</Link></li>
  </ul>
</div>
