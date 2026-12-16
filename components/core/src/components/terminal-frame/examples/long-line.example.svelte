<script lang="ts" module>
  export const title = 'Terminal frame with a long line';
  export const description =
    'A line wider than the frame scrolls sideways inside the viewport instead of being cut off: the edge fades while more is hidden, and the viewport becomes a labelled, focusable region so the keyboard can scroll it. The chrome shows the status as a coloured dot beside its word.';
</script>

<script lang="ts">
  import { TerminalFrame } from '@lostgradient/cinder';
</script>

<TerminalFrame title="Deploy log" status="connected">
  {#snippet children()}
    <pre style="margin: 0; padding: var(--cinder-space-3);">$ bun run deploy
uploading https://assets.example.com/releases/2026-12-15/a-very-long-path-with-no-break-in-it/chunks/vendor-framework-runtime-and-polyfills.bundle.min.js.map?signature=0123456789abcdef0123456789abcdef&expires=1797379200</pre>
  {/snippet}
</TerminalFrame>
