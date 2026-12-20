<script lang="ts">
  import { Card, StackedSections } from '@lostgradient/cinder';

  const chapters = [
    {
      step: '01',
      title: 'Plan',
      body: 'Pick the work for the week.',
      detail: 'Start with what blocks someone else, then what ships soonest.',
    },
    {
      step: '02',
      title: 'Build',
      body: 'Ship one change at a time.',
      detail: 'Small changes are easier to review and easier to undo.',
    },
    {
      step: '03',
      title: 'Review',
      body: 'Read every change before it lands.',
      detail: 'Run it, not just read it: the screen is the specification.',
    },
    {
      step: '04',
      title: 'Release',
      body: 'Publish, then watch it in use.',
      detail: 'The first hour after a release tells you the most.',
    },
  ];
</script>

<!-- The scroll container is focusable so a keyboard can scroll it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="scroller" role="region" aria-label="Chapters" tabindex="0">
  <StackedSections
    items={chapters}
    getKey={(chapter) => chapter.step}
    runway="auto"
    label="How we work"
  >
    {#snippet section(chapter)}
      <Card>
        <div class="chapter">
          <h2 class="heading">
            <span>{chapter.step}</span>
            {chapter.title}
          </h2>
          <div class="copy">
            <p>{chapter.body}</p>
            <p>{chapter.detail}</p>
          </div>
        </div>
      </Card>
    {/snippet}
  </StackedSections>
</div>

<style>
  .scroller {
    block-size: 60vh;
    overflow-y: auto;
    padding: var(--cinder-space-4);
  }

  .chapter {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-6);
  }

  .heading {
    display: flex;
    gap: var(--cinder-space-3);
    margin: 0;
    font-size: var(--cinder-text-lg);
  }

  .copy {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
  }

  .copy p {
    margin: 0;
  }
</style>
