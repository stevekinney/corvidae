<script lang="ts" module>
  export const title = 'Feed event tones and variants';
  export const description =
    'Feed.Event inside its Feed parent: an icon marker, a quiet minimal marker, each status tone, and a long body that wraps. The tone colours the marker only; the words carry the meaning.';
</script>

<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import GitCommitHorizontal from '@lucide/svelte/icons/git-commit-horizontal';
  import Rocket from '@lucide/svelte/icons/rocket';
  import { Feed } from '@lostgradient/cinder';
</script>

<Feed aria-label="Deployment activity">
  <Feed.Event datetime="2026-05-12T15:30:00Z" timestamp="2m ago" tone="success">
    {#snippet icon()}<CircleCheck aria-hidden="true" />{/snippet}
    <p style="margin: 0;">Deploy to production finished in 48 seconds.</p>
  </Feed.Event>
  <Feed.Event datetime="2026-05-12T15:12:00Z" timestamp="20m ago" tone="info">
    {#snippet icon()}<Rocket aria-hidden="true" />{/snippet}
    <p style="margin: 0;">
      Ada Lovelace started a deploy of release 4.2.0, with a long note that wraps onto a second line
      so the marker and the connector line are seen beside a taller entry.
    </p>
  </Feed.Event>
  <Feed.Event datetime="2026-05-12T14:05:00Z" timestamp="1h ago" tone="error">
    {#snippet icon()}<CircleAlert aria-hidden="true" />{/snippet}
    <p style="margin: 0;">The staging deploy failed its health check.</p>
  </Feed.Event>
  <Feed.Event datetime="2026-05-12T13:40:00Z" timestamp="2h ago" tone="warning">
    {#snippet icon()}<GitCommitHorizontal aria-hidden="true" />{/snippet}
    <p style="margin: 0;">Grace Hopper pushed three commits to a protected branch.</p>
  </Feed.Event>
  <Feed.Event variant="minimal" datetime="2026-05-11T09:42:00Z" timestamp="Yesterday">
    <p style="margin: 0;">Alan Turing commented on issue #42.</p>
  </Feed.Event>
</Feed>
