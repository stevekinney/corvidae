<script lang="ts" module>
  export const title = 'Source status lines';
  export const description =
    'A connected source reads a green dot with a muted “Connected”; a source whose sign-in expired reads an amber dot with “Needs sign-in”, the reason and the same type chip. The word, not the colour, carries the meaning. The rows align on the text baseline (align-items: baseline), which is how a status word sits on the line of the sentence beside it.';
</script>

<script lang="ts">
  import { Chip, StatusDot } from '@lostgradient/cinder';
</script>

<div class="example-preview-column">
  <div class="example-preview-row" style="align-items: baseline;">
    <StatusDot word="Connected" />
    <span>Signed in as you, last tested 2 min ago</span>
    <Chip label="MCP server" />
  </div>
  <div class="example-preview-row" style="align-items: baseline;">
    <StatusDot word="Needs sign-in" />
    <span>Your GitHub sign-in expired on Oct 31.</span>
    <Chip label="MCP server" />
  </div>
</div>
