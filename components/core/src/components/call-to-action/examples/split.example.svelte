<script lang="ts" module>
  export const title = 'Split with a screenshot';
  export const description =
    'The copy beside an application screenshot; below 48rem of width the two stack, copy first.';
</script>

<script lang="ts">
  import { Button, CallToAction, Link } from '@lostgradient/cinder';

  const releases = [
    { name: 'v2.14.0', color: 'var(--cinder-status-success-solid)' },
    { name: 'v2.13.2', color: 'var(--cinder-status-success-solid)' },
    { name: 'v2.13.1', color: 'var(--cinder-status-danger-solid)' },
    { name: 'v2.13.0', color: 'var(--cinder-status-success-solid)' },
    { name: 'v2.12.4', color: 'var(--cinder-status-success-solid)' },
  ];
</script>

<CallToAction
  layout="split"
  tone="tint"
  title="See every deploy at once"
  description="One screen for what shipped, where it went, and who can undo it."
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Start a project</Button>
    <Link href="#tour">Take the tour</Link>
  {/snippet}
  {#snippet media()}
    <!-- A mock drawn from tokens, so it follows the theme. A real app swaps in a themed screenshot. -->
    <div
      role="img"
      aria-label="The deploys screen, listing five recent releases, one of them failed"
      style="display: grid; grid-template-columns: 5rem 1fr; min-block-size: 12rem; border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-md); background: var(--cinder-surface-raised); overflow: hidden;"
    >
      <div style="background: var(--cinder-surface-inset);"></div>
      <div
        style="display: grid; align-content: start; gap: var(--cinder-space-2); padding: var(--cinder-space-3);"
      >
        {#each releases as release (release.name)}
          <div
            style="display: flex; align-items: center; gap: var(--cinder-space-2); padding: var(--cinder-space-2); border-radius: var(--cinder-radius-sm); background: var(--cinder-surface-inset); color: var(--cinder-text-muted); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
          >
            <span
              style="inline-size: var(--cinder-space-2); block-size: var(--cinder-space-2); border-radius: 999px; background: {release.color};"
            ></span>
            {release.name}
          </div>
        {/each}
      </div>
    </div>
  {/snippet}
</CallToAction>
