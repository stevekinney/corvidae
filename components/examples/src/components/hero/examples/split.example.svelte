<script lang="ts" module>
  export const title = 'Split with a screenshot';
  export const description =
    'The copy beside a framed application screenshot; below 56rem of hero width the two stack, copy first.';
</script>

<script lang="ts">
  import { Button, Hero, Link } from '@lostgradient/cinder';

  const rows = [0, 1, 2, 3, 4];
</script>

<Hero
  headingLevel={2}
  layout="split"
  mediaFrame="framed"
  title="See every deploy at once"
  description="One screen for what shipped, where it went, and who can undo it."
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Start a project</Button>
    <Link href="#tour">Take the tour</Link>
  {/snippet}
  {#snippet media()}
    <!-- Drawn from tokens, not an image file, so the mock window follows the page's theme. -->
    <div
      role="img"
      aria-label="The deploys screen, listing five recent releases, one of them failed"
      style="display: grid; grid-template-columns: 29% minmax(0, 1fr); min-block-size: 12rem; background: var(--cinder-surface);"
    >
      <div style="padding: var(--cinder-space-4); background: var(--cinder-surface-inset);">
        <div
          style="inline-size: 55%; block-size: var(--cinder-space-2); border-radius: var(--cinder-radius-full); background: var(--cinder-accent-solid);"
        ></div>
      </div>
      <div
        style="display: grid; align-content: start; gap: var(--cinder-space-2); padding: var(--cinder-space-4);"
      >
        <div
          style="inline-size: 42%; block-size: var(--cinder-space-3); border-radius: var(--cinder-radius-full); background: var(--cinder-text-default);"
        ></div>
        {#each rows as row (row)}
          <div
            style="display: flex; align-items: center; gap: var(--cinder-space-2); padding: var(--cinder-space-2); border-radius: var(--cinder-radius-sm); background: var(--cinder-surface-inset);"
          >
            <span
              style="inline-size: var(--cinder-space-2); block-size: var(--cinder-space-2); border-radius: var(--cinder-radius-full); background: {row ===
              2
                ? 'var(--cinder-status-danger-text)'
                : 'var(--cinder-status-success-text)'};"
            ></span>
          </div>
        {/each}
      </div>
    </div>
  {/snippet}
</Hero>
