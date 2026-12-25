<script lang="ts" module>
  export const title = 'Chip modes';
  export const featured = true;
  export const description =
    'A display chip is a label. A toggle chip is outlined while off and tinted with a check while on. A removable chip ends in a remove button.';
</script>

<script lang="ts">
  import { Chip } from '@lostgradient/cinder';
  let pressed = $state(false);
  let selected = $state(true);
  let tags = $state(['JavaScript', 'TypeScript', 'Svelte']);
</script>

<!-- Manual check: click anywhere on the chip label text — onRemove must not fire. -->
<div class="example-preview-row">
  <Chip label="Display" />

  <Chip
    mode="toggle"
    label="Mute thread"
    {pressed}
    onPressedChange={(value) => {
      pressed = value;
    }}
  />

  <Chip
    mode="toggle"
    label="Follow thread"
    pressed={selected}
    onPressedChange={(value) => {
      selected = value;
    }}
  />

  {#each tags as tag (tag)}
    <Chip
      mode="removable"
      label={tag}
      onRemove={() => {
        tags = tags.filter((t) => t !== tag);
      }}
    />
  {/each}
</div>
