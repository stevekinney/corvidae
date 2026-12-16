<script lang="ts" module>
  export const title = 'Opt in to links and show the program title';
  export const description =
    'Visible HTTPS text becomes a link only when the host handles activation; titles arrive as bounded plain text.';
</script>

<script lang="ts">
  import { Terminal, type TerminalRendererController } from '@lostgradient/terminal';

  // A stand-in controller that replays a title sequence and a visible address; a real one forwards
  // a process's output.
  const controller: TerminalRendererController = {
    subscribeOutput(listener) {
      const text =
        '\u001b]0;deploy: staging\u0007Preview ready at https://example.com/preview/42\r\n';
      listener(new TextEncoder().encode(text), () => undefined);
      return () => undefined;
    },
    rendererFailed: () => undefined,
  };

  let programTitle = $state('');

  function openLink(url: string): void {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
</script>

<p>{programTitle}</p>
<div style="height: 24rem;">
  <Terminal
    title="Shell"
    state="writable"
    {controller}
    onLinkActivate={openLink}
    onTitleChange={(title) => (programTitle = title)}
  />
</div>
