<script lang="ts" module>
  export const title = 'Terminal output that scrolls';
  export const description =
    'A line wider than the block scrolls sideways inside it. Only output that scrolls takes a tab stop, so the keyboard can reach it, and the focus ring shows while it holds focus.';
</script>

<script lang="ts">
  import { TerminalOutput } from '@lostgradient/cinder';
  const value =
    '\u001b[32mPASS\u001b[0m build\n\u001b[36mINFO\u001b[0m uploading https://assets.example.com/releases/2026-12-15/a-very-long-path-with-no-break-in-it/chunks/vendor-framework-runtime-and-polyfills.bundle.min.js.map?signature=0123456789abcdef';
</script>

<TerminalOutput {value} aria-label="Deploy output" />
