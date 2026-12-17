<script lang="ts">
  /*
   * The app bar: the one row of chrome above the workbench. On the start side, the way back to
   * the component docs, the page heading and the theme menu (which names the open theme). On the
   * end side, undo and redo, the save state, the checks button (with the number of outstanding
   * findings), and Import and Export. Export is the page's one primary action.
   */
  import { Badge, Button } from '@lostgradient/cinder';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import Redo2 from '@lucide/svelte/icons/redo-2';
  import Undo2 from '@lucide/svelte/icons/undo-2';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import type { ExportReadiness } from './theme-check-types.ts';
  import ThemeInterchange from './theme-interchange.svelte';
  import ThemeWorkbenchLibrary from './theme-workbench-library.svelte';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { workbench: ThemeWorkbenchState; controller?: ThemeBuilderController | undefined };
  let { workbench, controller }: Props = $props();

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
      href="/"
      aria-label="Back to the Cinder components"
      data-testid="back-to-components"
    >
      <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
      <span class="app-bar__back-text">Components</span>
    </Button>
    <h1 id="theme-builder-heading" tabindex="-1">Theme builder</h1>
    {#if controller !== undefined}
      <ThemeWorkbenchLibrary {controller} {workbench} />
    {:else}
      <span class="app-bar__theme" data-testid="theme-name">{workbench.themeName}</span>
    {/if}
  </div>

  <div class="app-bar__end">
    {#if controller !== undefined}
      <div class="app-bar__history" role="group" aria-label="History">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-label="Undo"
          title={controller.undoLabel === null ? 'Undo' : `Undo ${controller.undoLabel}`}
          disabled={!controller.canUndo}
          onclick={() => void controller.undo()}
        >
          <Undo2 size={16} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          aria-label="Redo"
          title={controller.redoLabel === null ? 'Redo' : `Redo ${controller.redoLabel}`}
          disabled={!controller.canRedo}
          onclick={() => void controller.redo()}
        >
          <Redo2 size={16} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
    {/if}
    <span
      class="app-bar__save"
      data-testid="save-state"
      data-state={workbench.saveStatus}
      role="status"
    >
      {workbench.saveStatus === 'saved' ? 'Saved' : 'Not saved'}<span class="app-bar__save-detail"
        >&nbsp;locally</span
      >
    </span>
    {#if notice !== null}
      <span class="app-bar__notice" aria-hidden="true" data-testid="history-notice">{notice}</span>
    {/if}
    {#if exportBlocked}
      <!-- Visible beside the count, not only in its tooltip; the readiness below is read aloud. -->
      <span class="app-bar__blocked" aria-hidden="true" data-testid="export-blocked">
        Export blocked
      </span>
    {/if}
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
      Checks
      {#if issues > 0}
        <Badge
          variant={exportBlocked ? 'danger' : 'warning'}
          size="md"
          class="app-bar__count"
          data-testid="findings-count"
          >{issues}<span class="sr-only">&nbsp;{issues === 1 ? 'issue' : 'issues'}</span></Badge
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
    {#if controller !== undefined}
      <ThemeInterchange {controller} onReviewChecks={() => (workbench.checksOpen = true)} />
    {:else}
      <Button label="Export" variant="primary" size="sm" disabled />
    {/if}
  </div>
</header>

<style>
  /* The medium badge keeps the bar's 12px type step; without its block padding it stays no
     taller than the Checks label, so the label stays centred in its button. */
  .app-bar :global(.app-bar__count) {
    padding-block: 0;
  }
  .app-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    min-width: 0;
    padding: 8px 16px;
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
  /* At large text the theme menu drops under the title rather than squeezing its name. */
  .app-bar__start {
    flex: 1 1 auto;
    flex-wrap: wrap;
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
  .app-bar__theme,
  .app-bar__save {
    flex-shrink: 0;
    max-width: 100%;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  /* The notice wraps rather than cutting the name of what was undone (WCAG 1.4.4). */
  .app-bar__notice {
    max-width: min(22rem, 100%);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  .app-bar__blocked {
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
    white-space: nowrap;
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
  /* A phone keeps the start side on one line and moves the actions to a second row. */
  @media (max-width: 767.98px) {
    .app-bar {
      padding: 8px 12px;
    }
    /* The actions keep their size; at the narrowest widths they take another row instead of
       squeezing Undo and Redo below their targets. */
    .app-bar__end {
      flex: 1 1 100%;
      flex-wrap: wrap;
      gap: 4px;
      justify-content: space-between;
    }
    .app-bar__save-detail,
    .app-bar__blocked,
    .app-bar__back-text {
      display: none;
    }
    /* Beside the save state when it fits, otherwise on a row of its own, never a sliver. */
    .app-bar__notice {
      flex: 1 1 8rem;
      min-width: 0;
    }
  }
</style>
