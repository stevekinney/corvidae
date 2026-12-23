<!--
  `RelativeTime` server-rendered by `unhydrated-relative-time.playwright.ts` and never hydrated
  (COR-3465). The invalid date draws an empty element, as it did before.
-->
<script lang="ts">
  import { RelativeTime } from '@lostgradient/cinder';
</script>

<p data-testid="default">Published <RelativeTime date="2026-12-22T15:00:00Z" /></p>
<p data-testid="german">
  Veröffentlicht <RelativeTime date="2026-12-22T15:00:00Z" locale="de-DE" />
</p>
<p data-testid="zoned">
  Published in Denver <RelativeTime date="2026-12-22T02:00:00Z" timeZone="America/Denver" />
</p>
<p data-testid="invalid">Published <RelativeTime date="not-a-date" /></p>
