<script lang="ts" module>
  export const title = 'Vertical toolbar';
  export const description =
    'Vertical orientation swaps the roving axis to Up and Down. A tool palette is a set of toggles: the active tool is pressed.';
</script>

<script lang="ts">
  import { Button, Toolbar } from '@lostgradient/cinder';

  let tool = $state('select');
</script>

<Toolbar aria-label="Canvas tools" orientation="vertical">
  <Toolbar.Group>
    <Button variant="secondary" aria-pressed={tool === 'select'} onclick={() => (tool = 'select')}
      >Select</Button
    >
    <Button variant="secondary" aria-pressed={tool === 'pen'} onclick={() => (tool = 'pen')}
      >Pen</Button
    >
    <Button variant="secondary" aria-pressed={tool === 'comment'} onclick={() => (tool = 'comment')}
      >Comment</Button
    >
  </Toolbar.Group>
</Toolbar>
