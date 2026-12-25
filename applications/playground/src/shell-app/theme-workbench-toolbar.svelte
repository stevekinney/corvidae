<script lang="ts">
  /*
   * The app bar: the one row of chrome above the workbench, in three groups with a rule between
   * them. Where you are: the way back to the component docs and the page heading. The theme you are
   * editing: its menu, undo and redo, and whether it is saved. What you do with it: the checks
   * (with the number of outstanding findings), then Import and Export, the page's primary action.
   */
  import { Badge, Button, Dropdown } from '@lostgradient/cinder';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import Redo2 from '@lucide/svelte/icons/redo-2';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import Upload from '@lucide/svelte/icons/upload';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { historyPhrase } from './theme-builder-core.svelte.ts';
  import type { ExportReadiness } from './theme-check-types.ts';
  import ThemeInterchange from './theme-interchange.svelte';
  import type { WorkbenchLayout } from './theme-workbench-layout.ts';
  import ThemeWorkbenchLibrary from './theme-workbench-library.svelte';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    layout: WorkbenchLayout;
    controller?: ThemeBuilderController | undefined;
  };
  let { workbench, controller, layout }: Props = $props();

  /** What the checks button says about exporting the checked revision. */
  const READINESS_LABELS: Record<ExportReadiness, string> = {
    checking: 'Checks running',
    stale: 'Checks out of date',
    'blocked-invalid-source': 'Export blocked: invalid source',
    'blocked-accessibility-errors': 'Export blocked: accessibility errors',
    'needs-review': 'Export held: items need review',
    ready: 'No blocking findings in the checked scenes',
  };

  const issues = $derived(workbench.findingsCount);
  /** Whether the import dialog is open: Import on the bar, or the phone's More menu. */
  let importing = $state(false);
  const exportBlocked = $derived(workbench.exportReadiness.startsWith('blocked'));

  /*
   * An undo, redo or reset shows beside the save state for a few seconds, since it can change
   * values the author is not looking at. Assistive technology already hears it from the page's
   * announcer, so this copy is visual only.
   */
  const NOTICE_MILLISECONDS = 4000;
  let notice = $state<string | null>(null);
  $effect(() => {
    const latest = controller?.historyNotice ?? null;
    if (latest === null) return;
    notice = latest.text;
    const timer = setTimeout(() => (notice = null), NOTICE_MILLISECONDS);
    return () => clearTimeout(timer);
  });
</script>

<header class="app-bar" aria-label="Theme builder toolbar">
  <div class="app-bar__start">
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      href="/"
      data-velveteen-reload
      aria-label="Back to the Cinder components"
      title="Back to the Cinder components"
      data-testid="back-to-components"
    >
      <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
    </Button>
    <h1 id="theme-builder-heading" tabindex="-1">Theme builder</h1>
    <span class="app-bar__rule" aria-hidden="true"></span>
    {#if controller !== undefined}
      <ThemeWorkbenchLibrary {controller} {workbench} />
    {:else}
      <!-- Before the page starts, the theme menu's own trigger stands disabled, so the bar has its
           final shape from the first paint and nothing moves when the menu turns on. Its look
           matches theme-workbench-library.svelte. -->
      <div class="app-bar__library">
        <Dropdown id="theme-builder-theme-menu-loading">
          <Dropdown.Trigger
            variant="secondary"
            size="sm"
            disabled
            aria-label={`Theme: ${workbench.themeName}`}
          >
            <span class="theme-name" data-testid="theme-name">{workbench.themeName}</span>
          </Dropdown.Trigger>
        </Dropdown>
      </div>
    {/if}
    <div class="app-bar__history" role="group" aria-label="History">
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label="Undo"
        title={controller?.undoLabel == null
          ? 'Undo'
          : `Undo ${historyPhrase(controller.undoLabel)}`}
        disabled={!controller?.canUndo}
        onclick={() => void controller?.undo()}
      >
        <Undo2 size={16} strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        aria-label="Redo"
        title={controller?.redoLabel == null
          ? 'Redo'
          : `Redo ${historyPhrase(controller.redoLabel)}`}
        disabled={!controller?.canRedo}
        onclick={() => void controller?.redo()}
      >
        <Redo2 size={16} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
    <!-- Save state and the last action share one cell, so a message never moves a button
         (UX audit A7, B3). Undo and Redo sit before it, at the start of the bar, where nothing
         that changes width comes before them. -->
    <div class="app-bar__status" data-testid="app-bar-status">
      <span
        class="app-bar__save"
        class:app-bar__covered={notice !== null}
        data-testid="save-state"
        data-state={workbench.saveStatus}
        role="status"
      >
        {#if workbench.saveStatus === 'saved'}
          <CircleCheck size={14} strokeWidth={2} aria-hidden="true" />
        {:else}
          <CircleAlert size={14} strokeWidth={2} aria-hidden="true" />
        {/if}
        <span class="app-bar__save-word"
          >{workbench.saveStatus === 'saved' ? 'Saved' : 'Not saved'}</span
        ><span class="app-bar__save-detail">&nbsp;locally</span>
      </span>
      {#if notice !== null}
        <span class="app-bar__notice" aria-hidden="true" data-testid="history-notice">{notice}</span
        >
      {/if}
    </div>
  </div>

  <div class="app-bar__end">
    <!-- Import, Export and the phone's More menu render before the page starts too, disabled,
         so the bar keeps one shape from the first paint. -->
    <Button
      variant="ghost"
      size="sm"
      aria-haspopup="dialog"
      aria-expanded={workbench.checksOpen}
      aria-describedby="theme-builder-readiness"
      onclick={() => (workbench.checksOpen = !workbench.checksOpen)}
      title={READINESS_LABELS[workbench.exportReadiness]}
      data-testid="open-checks"
    >
      <ListChecks class="app-bar__checks-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
      Checks
      {#if issues > 0}
        <Badge
          variant={exportBlocked ? 'danger' : 'warning'}
          size="md"
          class="app-bar__count"
          data-testid="findings-count"
          >{issues}{#if exportBlocked}<span class="app-bar__to-fix" data-testid="export-blocked"
              >&nbsp;to fix</span
            >{:else}<span class="sr-only">&nbsp;{issues === 1 ? 'issue' : 'issues'}</span
            >{/if}</Badge
        >
      {/if}
    </Button>
    <span
      class="sr-only"
      id="theme-builder-readiness"
      data-testid="export-readiness"
      data-readiness={workbench.exportReadiness}
    >
      {READINESS_LABELS[workbench.exportReadiness]}
    </span>
    <span class="app-bar__rule" aria-hidden="true"></span>
    <ThemeInterchange
      {controller}
      bind:importing
      onReviewChecks={() => (workbench.checksOpen = true)}
    />
    <!-- A phone keeps the bar to one row: Back, Undo, Redo and Import move into this menu.
           Wider screens hide it and show those on the bar. -->
    <div class="app-bar__more">
      <Dropdown id="theme-builder-more">
        <Dropdown.Trigger
          variant="ghost"
          size="sm"
          iconOnly
          caretVisible={false}
          aria-label="More actions"
        >
          <Ellipsis size={16} strokeWidth={1.75} aria-hidden="true" />
        </Dropdown.Trigger>
        <!-- The trigger sets the phone bar's first-paint size. The closed menu has no
             layout and is only reachable on a phone, including after a resize. -->
        {#if layout === 'mobile'}
          <Dropdown.Menu>
            <Dropdown.Item disabled={!controller?.canUndo} onclick={() => void controller?.undo()}>
              <Undo2 size={16} strokeWidth={1.75} aria-hidden="true" />
              {controller?.undoLabel == null
                ? 'Undo'
                : `Undo ${historyPhrase(controller.undoLabel)}`}
            </Dropdown.Item>
            <Dropdown.Item disabled={!controller?.canRedo} onclick={() => void controller?.redo()}>
              <Redo2 size={16} strokeWidth={1.75} aria-hidden="true" />
              {controller?.redoLabel == null
                ? 'Redo'
                : `Redo ${historyPhrase(controller.redoLabel)}`}
            </Dropdown.Item>
            <Dropdown.Item
              disabled={(controller?.draft ?? null) === null}
              onclick={() => (importing = true)}
            >
              <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
              Import a theme…
            </Dropdown.Item>
            <Dropdown.Separator />
            <Dropdown.Item href="/" data-velveteen-reload>
              <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
              Back to the components
            </Dropdown.Item>
          </Dropdown.Menu>
        {/if}
      </Dropdown>
    </div>
  </div>
</header>

<style>
  /* The medium badge keeps the bar's 12px type step; without its block padding it stays no
     taller than the Checks label, so the label stays centred in its button. */
  .app-bar :global(.app-bar__count) {
    padding-block: 0;
  }
  /* Relative, for the phone's notice that hangs just under the bar. */
  .app-bar {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    min-width: 0;
    padding: 8px var(--theme-edge, 12px);
    border-block-end: 1px solid var(--cinder-border);
    background: var(--cinder-surface-raised);
  }
  .app-bar__start,
  .app-bar__end,
  .app-bar__history {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  /*
   * At large text the theme menu drops under the title rather than squeezing its name. The
   * group asks for no more than 24rem beside the actions, so they keep the first row on a
   * laptop, and its own items wrap inside it instead.
   */
  .app-bar__start {
    flex: 1 1 0;
    flex-wrap: wrap;
    min-width: min(100%, 24rem);
  }
  .app-bar__end {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .app-bar__history {
    flex-shrink: 0;
    gap: 2px;
  }
  /*
   * The title and the save state may shrink and wrap, breaking inside a long word, so a long
   * title or a translated status stays inside the bar instead of pushing the controls off it.
   */
  h1 {
    min-width: 0;
    margin: 0;
    font-size: var(--cinder-text-md);
    font-weight: var(--cinder-font-semibold);
    overflow-wrap: anywhere;
  }
  h1:focus {
    outline: none;
  }
  /* Whole at its own width, and never wider than the bar: a long status breaks inside itself. */
  /* The disabled theme trigger shown before the page starts: the theme menu's own layout
     (theme-workbench-library.svelte), so the swap to the live menu moves nothing. */
  .app-bar__library {
    display: flex;
    align-items: center;
    min-width: 0;
  }
  /* The disabled and live triggers share this rule. Let the font size the line so tall glyphs
     fit at large text sizes. Remove just the outer leading to keep a one-line label one em tall. */
  .app-bar :global(.theme-name) {
    display: inline-block;
    min-width: 0;
    max-width: 16rem;
    white-space: normal;
    overflow-wrap: break-word;
    text-align: start;
    line-height: normal;
    margin-block: calc((1em - 1lh) / 2);
    vertical-align: bottom;
  }
  /*
   * One cell of a set width: the save state, and over it for a moment the last action. Its width
   * comes from the bar, never from the message, so nothing beside it moves when one shows.
   */
  .app-bar__status {
    position: relative;
    display: grid;
    flex: 1 1 8rem;
    min-width: 6rem;
    max-width: 20rem;
    align-items: center;
  }
  .app-bar__status > * {
    grid-area: 1 / 1;
  }
  .app-bar__save {
    display: flex;
    align-items: center;
    min-width: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  .app-bar__covered {
    visibility: hidden;
  }
  /*
   * The notice wraps rather than cutting the name of what was undone (WCAG 1.4.4). It starts
   * on the save state's line and a second line hangs below the bar on the bar's own surface,
   * so a long message never makes the bar taller and moves the page.
   */
  .app-bar__notice {
    position: absolute;
    inset-block-start: 50%;
    inset-inline: -4px 0;
    z-index: 1;
    min-width: 0;
    padding-inline: 4px;
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-raised);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
    line-height: 1.25;
    overflow-wrap: anywhere;
    transform: translateY(-0.625em);
  }
  .app-bar__save :global(svg) {
    flex: none;
    margin-inline-end: 6px;
  }
  .app-bar__save[data-state='saved'] :global(svg) {
    color: var(--cinder-status-success-text);
  }
  .app-bar__save:not([data-state='saved']) :global(svg) {
    color: var(--cinder-status-warning-text);
  }
  /* The line between two groups of the bar. */
  .app-bar__rule {
    flex: none;
    inline-size: 1px;
    block-size: 1.25rem;
    margin-inline: 4px;
    background: var(--cinder-border);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /*
   * The count's hidden "issues" word sits inside the badge's own box. Left at its static place
   * it hung below the button's label, so the label read as sitting low in the button.
   */
  :global([data-testid='findings-count']) {
    position: relative;
  }
  :global([data-testid='findings-count'] > .sr-only) {
    inset-block-start: 0;
    inset-inline-start: 0;
  }
  .app-bar__more {
    display: none;
  }
  /* A menu row that is a link reads as the rows beside it. */
  :global([role='menuitem'][data-velveteen-reload]) {
    text-decoration: none;
  }
  /* With room to spare the last action shows beside the save state rather than over it. */
  @media (min-width: 1200px) {
    .app-bar__status {
      grid-template-columns: auto minmax(0, 1fr);
      column-gap: 12px;
      max-width: 28rem;
    }
    .app-bar__status > .app-bar__notice {
      grid-area: 1 / 2;
    }
    .app-bar__covered {
      visibility: visible;
    }
  }
  @media (min-width: 768px) and (max-width: 959.98px) {
    .app-bar {
      gap: 8px;
    }
    /* Reserve the width of the save state before deciding to wrap the toolbar. */
    .app-bar__status {
      flex-basis: 5rem;
      min-width: 5rem;
    }
    /* No room for both words here, and squeezed together each broke in its middle. */
    .app-bar__save-detail {
      display: none;
    }
  }
  /*
   * A phone keeps the bar to one row: the theme menu on the start side, the save state, Checks,
   * Export and More on the end, without their icons: the words need the width. The page's title is
   * read to screen readers; Back, Undo, Redo and Import are in More. Enlarged text may wrap.
   */
  @media (max-width: 767.98px) {
    /* Rows sit far enough apart that the Checks count, which rises above its button, never
       reaches a wrapped row above it (320px, enlarged text). */
    .app-bar {
      flex-wrap: wrap;
      gap: 0.75em 4px;
      padding: 8px var(--theme-edge, 12px);
    }
    /* The theme name keeps room for its words; enlarged text moves the actions to a second row
       rather than breaking the name inside a word. */
    /* Sized to its content: when the theme menu and save state do not fit beside the actions,
       the actions take a second row, rather than either breaking inside a word. */
    .app-bar__start {
      flex: 1 1 auto;
      flex-wrap: nowrap;
      gap: 8px;
      min-width: auto;
    }
    .app-bar__end {
      flex: 0 1 auto;
      margin-inline-start: auto;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 4px;
    }
    .app-bar__status {
      position: static;
      flex: 0 0 auto;
      min-width: 0;
      max-width: 6rem;
    }
    /*
     * The cell is a word wide here: the last action shows just under the bar, over the line
     * below it, for a moment, rather than growing the bar and pushing the page down.
     */
    .app-bar__notice {
      position: absolute;
      inset-block-start: 100%;
      inset-inline: 12px;
      z-index: 1;
      padding: 4px 8px;
      transform: none;
      border: 1px solid var(--cinder-border);
      border-radius: var(--cinder-radius-md);
      background: var(--cinder-surface-raised);
    }
    .app-bar__covered {
      visibility: visible;
    }
    .app-bar__history,
    .app-bar__rule,
    .app-bar__save :global(svg),
    .app-bar :global(.app-bar__checks-icon),
    /* With its wrapper: an empty one still took a gap, which pushed the word off center. */
    .app-bar :global([data-testid='open-export'] > :has(> svg)),
    .app-bar__to-fix,
    .app-bar :global([data-testid='back-to-components']) {
      display: none;
    }
    .app-bar__more {
      display: block;
    }
    .app-bar :global([data-testid='open-export']),
    .app-bar :global([data-testid='open-checks']) {
      padding-inline: 8px;
    }
    .app-bar :global([data-testid='open-checks']) {
      gap: 4px;
      /* Without its icon the word alone read as a status, not something to press. */
      border-color: var(--cinder-border-control);
    }
    .app-bar :global([data-testid='open-checks'] .app-bar__count) {
      min-inline-size: 1.5em;
      padding-inline: 0.25em;
      justify-content: center;
    }
    /*
     * The bar has no width to spare at 375px. When the checks find something, "Saved" gives its
     * width to the count inside the Checks button and leaves its check mark; the word is still
     * read out. "Not saved" always keeps its words.
     */
    .app-bar:has(:global(.app-bar__count)) .app-bar__save[data-state='saved'] :global(svg) {
      display: block;
      margin-inline-end: 0;
    }
    .app-bar:has(:global(.app-bar__count)) .app-bar__save[data-state='saved'] .app-bar__save-word {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .app-bar__save-detail {
      display: none;
    }
    h1 {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: -1px;
      padding: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
  /* At double text size, keep More on the same row as Checks and Export. */
  @media (max-width: 359.98px) {
    /* Inside the button the count would push More down a row, so here it hangs off the corner. */
    .app-bar :global([data-testid='open-checks']) {
      position: relative;
      overflow: visible;
    }
    /* The label moves toward the start, clear of the count. */
    .app-bar :global([data-testid='open-checks']:has(.app-bar__count)) {
      padding-inline: 8px 1.8em;
    }
    .app-bar :global([data-testid='open-checks'] .app-bar__count) {
      position: absolute;
      inset-block-start: -0.625em;
      inset-inline-end: -0.125em;
    }
  }
</style>
