<script lang="ts" module>
  export const title = 'Watch a session you do not own';
  export const description =
    "A read-only view keeps the owner's grid, scrolls locally, and never reports geometry.";
</script>

<script lang="ts">
  import { Terminal, type TerminalRendererController } from '@lostgradient/terminal';

  // A stand-in controller that replays a fixed deploy log; a real one forwards another reader's
  // session. It has no `input`, so the terminal is a viewer and sends nothing.
  const controller: TerminalRendererController = {
    subscribeOutput(listener) {
      const text =
        'Deploying release 42\r\nMigrating the database... done\r\nRoll out complete\r\n';
      listener(new TextEncoder().encode(text), () => undefined);
      return () => undefined;
    },
    rendererFailed: () => undefined,
  };
</script>

<div style="height: 24rem;">
  <Terminal
    title="Deploy log"
    state="read-only"
    {controller}
    ownerGeometry={{ columns: 132, rows: 43 }}
    ariaLabel="Deploy log"
  />
</div>
