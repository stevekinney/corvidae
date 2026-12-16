<script lang="ts" module>
  export const title = 'Render a session';
  export const description =
    'Mount a terminal for a session controller and size the process to the grid the engine measured.';
</script>

<script lang="ts">
  import {
    Terminal,
    type TerminalGeometry,
    type TerminalRendererController,
    type TerminalState,
  } from '@lostgradient/terminal';

  // The session controller owns the process and the transport; the terminal only borrows it. This
  // stand-in replays a fixed build log, where a real one forwards a process's output.
  const controller: TerminalRendererController = {
    subscribeOutput(listener) {
      const text = '$ bun run build\r\nBundled 214 modules in 1.8s\r\n$ ';
      listener(new TextEncoder().encode(text), () => undefined);
      return () => undefined;
    },
    rendererFailed: () => undefined,
  };

  let terminalState = $state<TerminalState>('connecting');
  let grid = $state('Measuring…');

  function handleGeometryChange(geometry: TerminalGeometry): void {
    // Create or resize the process with the grid the engine measured, never an estimate.
    grid = `${geometry.columns} columns by ${geometry.rows} rows`;
    terminalState = 'writable';
  }
</script>

<p>{grid}</p>
<div style="height: 24rem;">
  <Terminal
    title="Build shell"
    state={terminalState}
    {controller}
    onGeometryChange={handleGeometryChange}
  />
</div>
