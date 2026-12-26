<!--
  Chips with a leading icon for `chip-breakable-icon.playwright.ts` (COR-3631): on one line and
  wrapped, in every size and density, and one that is not `breakable`.
-->
<script lang="ts">
  import { Chip } from '@lostgradient/cinder';

  const SHAPES = [
    { id: 'md', size: 'md', density: {} },
    { id: 'sm', size: 'sm', density: {} },
    { id: 'toolbar', size: 'md', density: { density: 'toolbar' } },
  ] as const;
  const LABELS = [
    { id: 'one', label: 'Washington Virginia Vale', width: 320 },
    { id: 'many', label: 'Washington Virginia Vale and the neighborhoods beside it', width: 160 },
  ];
</script>

{#snippet icon()}
  <svg class="cinder-icon-sm" viewBox="0 0 16 16" aria-hidden="true"
    ><circle cx="8" cy="8" r="7" /></svg
  >
{/snippet}

{#each SHAPES as shape (shape.id)}
  {#each LABELS as text (text.id)}
    <div style="inline-size: {text.width}px; margin-block-end: 8px">
      <div data-testid="display-{shape.id}-{text.id}">
        <Chip
          label={text.label}
          size={shape.size}
          {...shape.density}
          breakable
          leadingIcon={icon}
        />
      </div>
      <div data-testid="toggle-{shape.id}-{text.id}">
        <Chip
          mode="toggle"
          pressed={false}
          label={text.label}
          size={shape.size}
          {...shape.density}
          breakable
          leadingIcon={icon}
        />
      </div>
      <div data-testid="removable-{shape.id}-{text.id}">
        <Chip
          mode="removable"
          label={text.label}
          size={shape.size}
          {...shape.density}
          breakable
          leadingIcon={icon}
        />
      </div>
    </div>
  {/each}
  <div data-testid="rigid-{shape.id}">
    <Chip label="Rigid" size={shape.size} {...shape.density} leadingIcon={icon} />
  </div>
{/each}
