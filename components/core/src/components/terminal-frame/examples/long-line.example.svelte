<script lang="ts" module>
  export const title = 'Terminal frame with a long line';
  export const description =
    'A line wider than the frame scrolls sideways inside the viewport instead of being cut off, and the chrome shows the status as a coloured dot beside its word.';
</script>

<script lang="ts">
  import { TerminalFrame } from '@lostgradient/cinder';
</script>

<TerminalFrame title="Deploy log" status="connected" style="max-inline-size: 28rem;">
  {#snippet children()}
    <pre style="margin: 0; padding: var(--cinder-space-3);">$ bun run deploy
uploading https://assets.example.com/releases/2026-12-15/a-very-long-path-with-no-break-in-it/bundle.min.js.map</pre>
  {/snippet}
</TerminalFrame>
