<script lang="ts" module>
  /**
   * The examples Everything shows, in page order. A curated set: the rest of Cinder's examples
   * load only when someone picks their component. Every id must exist in the examples table;
   * `theme-preview-everything.test.ts` checks them against the example files.
   */
  export const EVERYTHING_EXAMPLES = {
    // The page header is composed below: each page-header example shows several headers.
    header: ['navigation-bar/basic'],
    overview: ['banner/basic', 'statistic-group/cards-variant', 'tabs/with-count'],
    activity: ['line-chart/multi-series', 'data-table/roster', 'pagination/with-total'],
    aside: [
      'description-list/formatted-values',
      'meter/segmented-thresholds',
      'status-dot/statuses',
      'avatar-group/basic',
    ],
    // Examples that print their own value back ("Selected: us") read as a demo, not a product,
    // so the slider is composed below: every slider example prints its value.
    settings: [
      'form-section/account-settings',
      'select/accent-tone',
      'radio-group/basic',
      'toggle/basic',
      'tag-input/pre-populated',
      'form-actions/unsaved-changes',
    ],
    controls: [
      'button/variants',
      'button-group/basic',
      'segmented-control/counts',
      'chip/variants',
      'badge/variants',
    ],
    feedback: [
      'callout/variants',
      'progress/with-label',
      'steps/status',
      'skeleton/lines-and-card',
      'empty-state/basic',
    ],
    // Not text/variants: its three heading steps alone would put the page over UI-024's
    // budget of 11 size and weight pairs; the page header and statistics already set headings.
    // Not link/basic, a list of link styles: links show in the breadcrumbs and the navigation.
    writing: ['kbd/basic', 'code-block/with-language'],
  } as const;
</script>

<script lang="ts">
  /*
   * Everything: a dense sample of Cinder laid out as one product page (an app bar, a dashboard,
   * a settings form, then the controls, feedback, overlays and type a product uses), so a change
   * to almost any token visibly lands somewhere. The overlays are drawn in place, open, from the
   * overlay tokens around real Cinder content: a dialog, a menu and a tooltip. They are pictures
   * (`inert`), since a real overlay would close on the first click and take the page's focus.
   */
  import { Breadcrumbs, Button, Input, Kbd, PageHeader, Slider } from '@lostgradient/cinder';

  import Example from './theme-preview-example.svelte';

  const prefixOf = (exampleId: string): string => `everything-${exampleId.replace('/', '-')}`;
</script>

{#snippet examples(ids: readonly string[])}
  {#each ids as exampleId (exampleId)}
    <Example id={exampleId} prefix={prefixOf(exampleId)} />
  {/each}
{/snippet}

<div class="everything" data-testid="everything">
  <div class="everything__header">
    {@render examples(EVERYTHING_EXAMPLES.header)}
    <PageHeader
      headingLevel={2}
      title="Workspace overview"
      description="3 approvals waiting, 12 resolved this week"
    >
      {#snippet breadcrumbs()}
        <Breadcrumbs
          items={[
            { label: 'Home', href: '#' },
            { label: 'Projects', href: '#' },
            { label: 'Acme' },
          ]}
        />
      {/snippet}
      {#snippet actions()}
        <Button variant="secondary" size="sm" label="Invite" />
        <Button variant="primary" size="sm" label="New project" />
      {/snippet}
    </PageHeader>
  </div>

  <div class="everything__band">
    {@render examples(EVERYTHING_EXAMPLES.overview)}
  </div>

  <div class="everything__columns">
    <div class="everything__main">
      {@render examples(EVERYTHING_EXAMPLES.activity)}
    </div>
    <div class="everything__aside">
      {@render examples(EVERYTHING_EXAMPLES.aside)}
    </div>
  </div>

  <section class="everything__section" aria-labelledby="everything-settings">
    <h2 id="everything-settings">Settings</h2>
    <div class="everything__grid">
      {@render examples(EVERYTHING_EXAMPLES.settings)}
      <Slider label="Seats" value={12} min={1} max={50} />
    </div>
  </section>

  <section class="everything__section" aria-labelledby="everything-controls">
    <h2 id="everything-controls">Actions</h2>
    <div class="everything__flow">
      {@render examples(EVERYTHING_EXAMPLES.controls)}
    </div>
  </section>

  <section class="everything__section" aria-labelledby="everything-feedback">
    <h2 id="everything-feedback">Status</h2>
    <div class="everything__grid">
      {@render examples(EVERYTHING_EXAMPLES.feedback)}
    </div>
  </section>

  <section class="everything__section" aria-labelledby="everything-overlays">
    <h2 id="everything-overlays">Overlays, shown open</h2>
    <div class="overlays" inert data-testid="everything-overlays">
      <div class="overlay overlay--dialog" role="presentation">
        <p class="overlay__title">Rename workspace</p>
        <p class="overlay__body">Everyone in the workspace sees the new name.</p>
        <Input id="everything-overlay-name" label="Workspace name" value="Northwind" />
        <div class="overlay__actions">
          <Button variant="secondary" size="sm">Cancel</Button>
          <Button variant="primary" size="sm">Rename</Button>
        </div>
      </div>
      <div class="overlay-stack">
        <ul class="overlay overlay--menu" role="presentation">
          <li class="menu__item">Duplicate <Kbd>D</Kbd></li>
          <li class="menu__item menu__item--active">Move to folder</li>
          <li class="menu__item">Share</li>
          <li class="menu__separator" aria-hidden="true"></li>
          <li class="menu__item menu__item--danger">Delete</li>
        </ul>
        <p class="overlay overlay--tooltip">Copied to the clipboard</p>
      </div>
    </div>
  </section>

  <section class="everything__section" aria-labelledby="everything-writing">
    <h2 id="everything-writing">Writing</h2>
    <div class="everything__grid">
      {@render examples(EVERYTHING_EXAMPLES.writing)}
    </div>
  </section>
</div>

<style>
  .everything {
    display: grid;
    gap: var(--cinder-space-6);
    min-width: 0;
    color: var(--cinder-text-default);
  }
  .everything__header,
  .everything__band,
  .everything__main,
  .everything__aside {
    display: grid;
    gap: var(--cinder-space-4);
    align-content: start;
    min-width: 0;
  }
  .everything__columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-6);
  }
  .everything__section {
    display: grid;
    gap: var(--cinder-space-3);
    min-width: 0;
    padding-block-start: var(--cinder-space-4);
    border-block-start: 1px solid var(--cinder-border);
  }
  /* The navigation bar's brand already sets 16px semibold; the headings share it rather than
     adding a step to the page's type (UI-024's budget is 11 pairs). */
  .everything__section h2 {
    margin: 0;
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }
  .everything__grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-5);
    align-items: start;
  }
  .everything__flow {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-4);
    align-items: start;
  }
  /* Wrap to the next line rather than squeezing a control below its own width; only one wider
     than the whole row shrinks, to the row. */
  .everything__flow > :global(.example) {
    flex: 0 0 auto;
    max-width: 100%;
  }
  @media (min-width: 640px) {
    .everything__grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (min-width: 900px) {
    .everything__columns {
      grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
    }
  }

  /* The overlays, drawn open in place from the overlay tokens. */
  .overlays {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-6);
    align-items: start;
    padding: var(--cinder-space-5);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-overlay-backdrop);
  }
  .overlay {
    margin: 0;
    border: 1px solid var(--cinder-border);
    background: var(--cinder-surface-raised);
    color: var(--cinder-text-default);
    box-shadow: var(--cinder-shadow-overlay);
  }
  .overlay--dialog {
    display: grid;
    gap: var(--cinder-space-3);
    flex: 1 1 16rem;
    max-width: 22rem;
    padding: var(--cinder-overlay-padding);
    border-radius: var(--cinder-overlay-radius);
  }
  .overlay__title {
    margin: 0;
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }
  .overlay__body {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .overlay__actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--cinder-space-2);
  }
  .overlay-stack {
    display: grid;
    gap: var(--cinder-space-4);
    justify-items: start;
  }
  .overlay--menu {
    display: grid;
    min-width: 12rem;
    padding: var(--cinder-space-1);
    border-radius: var(--cinder-radius-md);
    list-style: none;
  }
  .menu__item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--cinder-space-4);
    padding: var(--cinder-space-1) var(--cinder-space-2);
    border-radius: var(--cinder-radius-sm);
    font-size: var(--cinder-text-sm);
  }
  .menu__item--active {
    background: var(--cinder-surface-hover);
  }
  .menu__item--danger {
    color: var(--cinder-status-danger-text);
  }
  .menu__separator {
    height: 1px;
    margin: var(--cinder-space-1) 0;
    background: var(--cinder-border);
  }
  .overlay--tooltip {
    padding: var(--cinder-space-1) var(--cinder-space-2);
    border-color: transparent;
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inverse);
    color: var(--cinder-text-inverse);
    font-size: var(--cinder-text-xs);
  }
</style>
