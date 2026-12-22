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
    activity: ['line-chart/multi-series', 'data-table/roster'],
    // The details list and the meter are composed below: the examples show a run's identifiers
    // and dates, or bars with no visible label, which read as a demo beside a dashboard.
    aside: ['status-dot/statuses', 'avatar-group/basic'],
    // Examples that print their own value back ("Selected: us") read as a demo, not a product,
    // so the select and the slider are composed below.
    settings: [
      'form-section/account-settings',
      'radio-group/basic',
      'toggle/basic',
      'form-actions/unsaved-changes',
    ],
    controls: [
      'button/variants',
      'button-group/basic',
      'segmented-control/counts',
      'chip/variants',
      'badge/variants',
    ],
    compactControls: ['button-group/vertical'],
    chat: ['chat/basic'],
    feedback: [
      'callout/variants',
      'progress/with-label',
      'steps/status',
      'skeleton/lines-and-card',
    ],
    // Not text/variants: its three heading steps alone would put the page over UI-024's
    // budget of 11 size and weight pairs; the page header and statistics already set headings.
    // Not link/basic, a list of link styles: links show in the breadcrumbs and the navigation.
    // Not kbd/basic, three samples that run together as one line: a sentence below uses Kbd.
    writing: ['code-block/with-language'],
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
  import {
    Breadcrumbs,
    Button,
    DescriptionList,
    EmptyState,
    Input,
    Kbd,
    Link,
    Meter,
    PageHeader,
    Select,
    Slider,
  } from '@lostgradient/cinder';

  import { onMount, tick, type Snippet } from 'svelte';

  import Example from './theme-preview-example.svelte';

  let {
    chat,
    onShown,
  }: {
    chat: Snippet<['picker' | 'composer' | 'conversation']>;
    onShown?: (() => void) | undefined;
  } = $props();
  let filtered = $state(true);

  const lastStage = 11;
  let stage = $state(0);
  onMount(() => {
    let active = true;
    void (async () => {
      // The picker, composer, and history each get a separate turn before dashboard layout.
      for (let next = 1; next <= lastStage; next += 1) {
        if (!active) return;
        stage = next;
        await tick();
        if (next < lastStage) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (active) onShown?.();
    })();
    return () => {
      active = false;
    };
  });
  const prefixOf = (exampleId: string): string => `everything-${exampleId.replace('/', '-')}`;
</script>

{#snippet examples(ids: readonly string[])}
  {#each ids as exampleId (exampleId)}
    <Example id={exampleId} prefix={prefixOf(exampleId)} />
  {/each}
{/snippet}

<div class="everything" data-testid="everything">
  {#if stage >= 1}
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
              { label: 'Home', href: '/' },
              { label: 'Theme builder', href: '/theme-builder' },
              { label: 'Preview' },
            ]}
          />
        {/snippet}
        {#snippet actions()}
          <Button variant="secondary" size="sm" label="Invite" />
          <Button variant="primary" size="sm" label="New project" />
        {/snippet}
      </PageHeader>
    </div>
  {/if}

  {#if stage >= 4}
    <div class="everything__band">
      {@render examples(EVERYTHING_EXAMPLES.overview)}
    </div>
  {/if}

  {#if stage >= 5}
    <div class="everything__columns">
      <div class="everything__main">
        {@render examples(EVERYTHING_EXAMPLES.activity.slice(0, 1))}
        {#if stage >= 6}
          {@render examples(EVERYTHING_EXAMPLES.activity.slice(1))}
        {/if}
      </div>
      {#if stage >= 6}
        <div class="everything__aside">
          <DescriptionList
            items={[
              { term: 'Plan', definition: 'Pro' },
              { term: 'Region', definition: 'United States, east' },
              { term: 'Renews', definition: 'January 4, 2027' },
            ]}
          />
          <div class="usage">
            <p class="usage__label" id="everything-storage">
              Storage <span class="usage__value">64 of 80 GB</span>
            </p>
            <Meter value={64} max={80} high={72} ariaLabelledby="everything-storage" />
          </div>
          {@render examples(EVERYTHING_EXAMPLES.aside)}
        </div>
      {/if}
    </div>
  {/if}

  {#if stage >= 7}
    <section class="everything__section" aria-labelledby="everything-settings">
      <h2 id="everything-settings">Settings</h2>
      <!--
      Two stacks, not a cell each: the account form is as tall as everything beside it, so a grid
      row per pair left an empty block above the second pair in the narrow column.
    -->
      <div class="everything__grid" data-testid="everything-settings">
        <div class="everything__stack">
          {@render examples(EVERYTHING_EXAMPLES.settings.slice(0, 1))}
          <Select
            id="everything-region"
            label="Region"
            value="us-east"
            options={[
              { value: 'us-east', label: 'United States, east' },
              { value: 'us-west', label: 'United States, west' },
              { value: 'ca-central', label: 'Canada, central' },
              { value: 'eu-west', label: 'Europe, west' },
              { value: 'ap-south', label: 'Asia Pacific, south' },
            ]}
          />
        </div>
        <div class="everything__stack">
          {@render examples(EVERYTHING_EXAMPLES.settings.slice(1, 3))}
          <Slider label="Seats" value={12} min={1} max={50} />
          {@render examples(EVERYTHING_EXAMPLES.settings.slice(3))}
        </div>
      </div>
    </section>
  {/if}

  {#if stage >= 8}
    <section class="everything__section" aria-labelledby="everything-controls">
      <h2 id="everything-controls">Actions</h2>
      <div class="everything__flow">
        {@render examples(EVERYTHING_EXAMPLES.controls.slice(0, 2))}
        {@render examples(EVERYTHING_EXAMPLES.compactControls)}
      </div>
      {@render examples(EVERYTHING_EXAMPLES.controls.slice(2, 3))}
      <div class="everything__flow">
        {@render examples(EVERYTHING_EXAMPLES.controls.slice(3))}
      </div>
    </section>
  {/if}

  {#if stage >= 9}
    <section class="everything__section" aria-labelledby="everything-feedback">
      <!-- Not "Status": the segmented control above already carries that word as its label. -->
      <h2 id="everything-feedback">Messages and progress</h2>
      <!--
      The callouts are as tall as the progress bar and the steps together, so those two share the
      column beside them; a grid cell each left an empty block beside the callouts (UX audit C9).
    -->
      <div class="everything__grid">
        {@render examples(EVERYTHING_EXAMPLES.feedback.slice(0, 1))}
        <div class="everything__stack">
          {@render examples(EVERYTHING_EXAMPLES.feedback.slice(1, 3))}
        </div>
        {@render examples(EVERYTHING_EXAMPLES.feedback.slice(3))}
        {#if filtered}
          <EmptyState
            kind="filtered"
            title="No failed deployments"
            description="Clear the status filter to see all deployments."
            onClearFilters={() => (filtered = false)}
          />
        {:else}
          <div class="everything__stack">
            <DescriptionList
              items={[
                { term: 'Production', definition: 'Deployed' },
                { term: 'Staging', definition: 'In progress' },
              ]}
            />
            <Button
              variant="secondary"
              label="Show failed deployments"
              onclick={() => (filtered = true)}
            />
          </div>
        {/if}
      </div>
    </section>
  {/if}

  <!-- The transcript measures its own scroll position when its messages arrive. -->
  {#if stage >= 1}
    <section class="everything__section" aria-labelledby="everything-chat">
      <h2 id="everything-chat">Chat</h2>
      <div>{@render chat(stage === 1 ? 'picker' : stage === 2 ? 'composer' : 'conversation')}</div>
    </section>
  {/if}

  {#if stage >= 10}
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
  {/if}

  {#if stage >= 11}
    <section class="everything__section" aria-labelledby="everything-writing">
      <h2 id="everything-writing">Writing</h2>
      <div class="everything__grid">
        <p class="everything__prose">
          Press <Kbd>⌘</Kbd>
          <Kbd>K</Kbd> to search every project. Drafts save as you type, and
          <Link href="#everything-writing" underline="always">the activity log</Link> keeps every change
          for 30 days.
        </p>
        {@render examples(EVERYTHING_EXAMPLES.writing)}
      </div>
    </section>
  {/if}
</div>

<style>
  /* Cinder controls reach a focus ring's width past their own box and hand it back with a
     negative margin (Breadcrumbs, SegmentedControl, the example wrapper). The padding keeps that
     reach inside the page instead of past the edge of the frame. */
  .everything {
    --cinder-code-block-edge: var(--cinder-border-strong);

    display: grid;
    gap: var(--cinder-space-6);
    min-width: 0;
    padding: calc(var(--cinder-ring-width) + max(var(--cinder-ring-offset), 1px));
    padding-inline: calc(
      var(--cinder-ring-width) + var(--cinder-ring-offset) + var(--cinder-space-1)
    );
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
  .everything__band {
    --cinder-statistic-value-font-size: var(--cinder-text-page-title);
  }
  .everything__columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-6);
  }
  .everything__section {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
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
  .everything__stack {
    display: grid;
    gap: var(--cinder-space-5);
    align-content: start;
    min-width: 0;
  }
  .everything__prose {
    margin: 0;
    font-size: var(--cinder-text-sm);
    line-height: var(--cinder-leading-relaxed);
  }
  .usage {
    display: grid;
    gap: var(--cinder-space-2);
  }
  .usage__label {
    display: flex;
    justify-content: space-between;
    gap: var(--cinder-space-2);
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-medium);
  }
  .usage__value {
    font-weight: var(--cinder-font-normal);
    color: var(--cinder-text-muted);
  }
  .everything__flow {
    container: variant-flow / inline-size;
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
  /* Let ButtonGroup own the joined borders in both orientations. */
  @container variant-flow (width < 15rem) {
    .everything__flow > :global([data-example='button-group/basic']) {
      display: none;
    }
  }
  @container variant-flow (width >= 15rem) {
    .everything__flow > :global([data-example='button-group/vertical']) {
      display: none;
    }
  }
  /* When pairs no longer fit, compare variants down the column. Matching
     row heights align chips and badges when both columns fit side by side. */
  @container variant-flow (width < 13rem) {
    .everything__flow :global(.example .example-preview-row) {
      display: grid;
      grid-auto-rows: minmax(var(--cinder-control-height-xs), auto);
      align-items: center;
      justify-items: start;
    }
  }
  /* Keep the last variant with its peers on phones. */
  @container variant-flow (13rem <= width < 23rem) {
    .everything__flow :global(.example .example-preview-row) {
      display: grid;
      grid-template-columns: repeat(3, max-content);
      justify-items: start;
    }
    .everything__flow :global(.example .example-preview-row:has(> .cinder-button)) {
      grid-template-columns: repeat(2, max-content);
    }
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
    min-inline-size: 0;
    overflow-wrap: anywhere;
    padding: min(4%, var(--cinder-space-5));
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
    grid-template-columns: minmax(0, 1fr);
    min-inline-size: 0;
    gap: var(--cinder-space-3);
    flex: 1 1 16rem;
    max-width: 22rem;
    padding: min(6%, var(--cinder-overlay-padding));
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
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--cinder-space-2);
  }
  .overlay-stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-inline-size: 0;
    inline-size: min(100%, 12rem);
    gap: var(--cinder-space-4);
    justify-items: start;
  }
  .overlay--menu {
    display: grid;
    inline-size: 100%;
    padding: var(--cinder-space-1);
    border-radius: var(--cinder-radius-md);
    list-style: none;
  }
  .menu__item {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: var(--cinder-space-1);
    padding: var(--cinder-space-1) var(--cinder-space-2);
    border-radius: max(
      0px,
      calc(var(--cinder-radius-md) - var(--cinder-space-1) - var(--cinder-border-width))
    );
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
