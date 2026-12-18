<script lang="ts" module>
  export const title = 'Chapters in a scroll container';
  export const description =
    'Each chapter pins in turn as the container scrolls, and the covered chapters step back.';
</script>

<script lang="ts">
  import { Card, ScrollArea, StackedSections } from '@lostgradient/cinder';

  const chapters = [
    {
      step: '01',
      title: 'Plan',
      body: 'Pick the work for the week.',
      detail: 'Start with what blocks someone else, then what ships soonest.',
      color: 'var(--cinder-chart-series-1)',
    },
    {
      step: '02',
      title: 'Build',
      body: 'Ship one change at a time.',
      detail: 'Small changes are easier to review and easier to undo.',
      color: 'var(--cinder-chart-series-2)',
    },
    {
      step: '03',
      title: 'Review',
      body: 'Read every change before it lands.',
      detail: 'Run it, not just read it: the screen is the specification.',
      color: 'var(--cinder-chart-series-3)',
    },
    {
      step: '04',
      title: 'Release',
      body: 'Publish, then watch it in use.',
      detail: 'The first hour after a release tells you the most.',
      color: 'var(--cinder-chart-series-4)',
    },
  ];
</script>

<!-- The scroll container is a ScrollArea, so its scrollbar and the fade at its trailing edge show that more chapters follow. -->
<ScrollArea label="Chapters" maxHeight="28rem" style="max-inline-size: 48rem; margin-inline: auto;">
  <!-- The inset is the stack's own padding, not the scroll container's, so each chapter pins at the container's top edge. -->
  <!-- runway="auto" leaves just enough room for the last chapter to pin, so the stack always finishes. -->
  <StackedSections
    style="padding-inline: var(--cinder-space-4); padding-block-start: var(--cinder-space-4);"
    items={chapters}
    getKey={(chapter) => chapter.step}
    runway="auto"
    label="How we work"
  >
    {#snippet section(chapter)}
      <!-- A stronger mix on the dark surface keeps each colour bright in both themes. -->
      <Card
        style="--cinder-surface: light-dark(color-mix(in oklab, {chapter.color} 24%, var(--cinder-surface-raised)), color-mix(in oklab, {chapter.color} 48%, var(--cinder-surface-raised)));"
      >
        <!-- The gap keeps the body below the visible strip, so a covered section shows only its name. -->
        <div style="display: flex; flex-direction: column; gap: 1.5rem;">
          <h2 style="display: flex; gap: 0.75rem; margin: 0; font-size: var(--cinder-text-lg);">
            <span>{chapter.step}</span>
            {chapter.title}
          </h2>
          <div style="display: flex; flex-direction: column; gap: 0.5rem;">
            <p style="margin: 0;">{chapter.body}</p>
            <p style="margin: 0;">{chapter.detail}</p>
          </div>
        </div>
      </Card>
    {/snippet}
  </StackedSections>
</ScrollArea>
