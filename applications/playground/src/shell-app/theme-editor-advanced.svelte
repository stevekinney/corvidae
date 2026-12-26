<!--
  @component
  The one place, last in every token editor, for what most people never need (UX audit B4): an
  editor's own extra controls first, then the facts someone wiring the theme into code looks
  for, the CSS property and the type. It stays open or closed from token to token.
-->
<script lang="ts">
  import { Collapsible, CopyableValue } from '@lostgradient/cinder';
  import type { Snippet } from 'svelte';
  import type { CatalogueRow } from './theme-builder-catalogue.ts';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import ThemeSourceDisclosure from './theme-source-disclosure.svelte';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  let {
    controller,
    workbench,
    row,
    compact = false,
    extra,
  }: {
    controller: ThemeBuilderController;
    workbench: ThemeWorkbenchState;
    row: CatalogueRow;
    /** In the phone's sheet, whose header leaves out the path to give the value room. */
    compact?: boolean | undefined;
    /** The editor's own controls that belong here, before the facts. */
    extra?: Snippet;
  } = $props();
</script>

<Collapsible
  lazy
  variant="flat"
  trigger="Advanced"
  bind:open={workbench.advancedOpen}
  data-testid="token-advanced"
>
  {#snippet children()}
    <div class="advanced">
      {@render extra?.()}
      <dl class="facts">
        {#if compact}
          <div>
            <dt>Path</dt>
            <dd><code>{row.path}</code></dd>
          </div>
        {/if}
        {#if row.cssProperty !== ''}
          <div>
            <dt>CSS property</dt>
            <dd><CopyableValue value={row.cssProperty} label={`Copy ${row.cssProperty}`} /></dd>
          </div>
        {/if}
        <div>
          <dt>Type</dt>
          <dd>
            {row.type}, {row.themeAware ? 'set per color mode' : 'shared by both color modes'}
          </dd>
        </div>
      </dl>
      <!-- Where the value comes from and what reads it: a long list computed on request, so it
           stays one more step away inside Advanced, a flat toggle rather than a box (C8). -->
      <ThemeSourceDisclosure {controller} {workbench} {row} />
    </div>
  {/snippet}
</Collapsible>

<style>
  .advanced {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .facts {
    display: grid;
    gap: 4px;
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .facts > div {
    display: grid;
    grid-template-columns: 5.75rem minmax(0, 1fr);
    /* Start, not baseline: a copyable value wraps beside its button, and a baseline taken from
       the button lifted the value's first line above its label. */
    align-items: start;
    gap: 8px;
  }
  dt {
    color: var(--cinder-text-muted);
  }
  dd {
    margin: 0;
    min-width: 0;
  }
  code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
  }
</style>
