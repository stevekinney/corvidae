<script lang="ts">
  /*
   * The theme builder workbench. One app bar, any draft notices, then the work itself, arranged
   * so a person can pick a token, change it, and see the effect without scrolling:
   *
   * - Wide and short landscape windows: three columns that scroll independently.
   * - Taller tablets: the token list beside the preview and editor, stacked.
   * - Below 768px: the page scrolls. The preview is a strip pinned to the top (it can expand),
   *   the token list follows, and choosing a token opens its editor in a sheet from the bottom.
   *   The sheet is modal: the page behind is blurred, and a tap there closes the sheet instead
   *   of reaching a token hidden behind it.
   *
   * The checks run for the whole page and open in a drawer from the app bar. The preview iframe
   * is mounted once and never moves, so it keeps its state across every layout change. Theme
   * values never style this chrome: they reach only the preview iframe.
   */
  import { Drawer } from '@lostgradient/cinder';
  import { onMount, untrack, type Snippet } from 'svelte';

  import { catalogueRowByPath } from './theme-builder-catalogue.ts';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import ThemeChecksDrawer from './theme-checks-drawer.svelte';
  import ThemePreviewNote from './theme-preview-note.svelte';
  import ThemeWorkbenchCatalogue from './theme-workbench-catalogue.svelte';
  import ThemeWorkbenchDraftBar from './theme-workbench-draft-bar.svelte';
  import ThemeWorkbenchEditor from './theme-workbench-editor.svelte';
  import { observeLayout, type WorkbenchLayout } from './theme-workbench-layout.ts';
  import ThemeWorkbenchPreview from './theme-workbench-preview.svelte';
  import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';
  import { provideWebFonts, ThemeWebFonts } from './theme-web-fonts-store.svelte.ts';
  import ThemeWorkbenchToolbar from './theme-workbench-toolbar.svelte';

  type Props = {
    workbench?: ThemeWorkbenchState;
    /** Replaces the selected token's value editor; tests use it to isolate the shell. */
    editor?: Snippet<[ThemeWorkbenchState]>;
    /** Where the preview iframe loads from; tests point it at a static fixture. */
    previewPath?: string;
    /** The draft, history and storage controller (COR-490); without it the shell is inert. */
    controller?: ThemeBuilderController | undefined;
  };
  let { workbench = new ThemeWorkbenchState(), editor, previewPath, controller }: Props = $props();

  // The open theme's Google fonts (UX audit B9), for the font field and the preview.
  const webFonts = new ThemeWebFonts();
  provideWebFonts(webFonts);
  $effect(() => {
    webFonts.open(controller?.library.activeId ?? null);
  });

  let layout = $state<WorkbenchLayout>('desktop');
  let announcement = $state('');
  let previewHeight = $state(0);
  // On a phone the frame stays pinned with its one row of controls, so it can always be enlarged.
  // An enlarged preview can cover a token even after the browser centers it for focus, so
  // nothing pins when those would take half the small viewport. The small viewport is the
  // height with Safari's toolbar showing, so the answer does not change as the toolbar moves.
  let smallViewport = $state(0);
  const pinPreview = $derived(
    !workbench.previewExpanded &&
      (workbench.picking || smallViewport === 0 || previewHeight * 2 < smallViewport),
  );
  /** What stays over the top of the list: the strip, and the finder's bar while it is there. */
  const coveredHeight = $derived(previewHeight + (workbench.picking ? workbench.pickBarHeight : 0));
  const compact = $derived(layout === 'mobile');
  const sheetHasNote = $derived(workbench.hasSheetNote);
  const selected = $derived(catalogueRowByPath(workbench.selectedTokenPath));

  onMount(() => {
    announcement = 'Theme builder';
    return observeLayout(window, (next) => {
      layout = next;
    });
  });

  $effect(() => {
    const active = controller;
    if (active === undefined) return;
    if (!untrack(() => active.ready)) void active.start();
    return () => active.stop();
  });

  function skipToolbar(event: MouseEvent): void {
    // The client router handles fragment links and resets focus during navigation.
    event.preventDefault();
    document.getElementById('theme-builder-main')?.focus();
  }
</script>

<div
  class="workbench"
  data-layout={layout}
  data-checks={workbench.checksOpen ? 'open' : undefined}
  data-testid="theme-workbench"
>
  <a class="skip-link" href="#theme-builder-main" onclick={skipToolbar}>Skip to the theme builder</a
  >
  <div class="sr-only" aria-live="polite" data-testid="workbench-announcer">
    {controller?.announcement || announcement}
  </div>

  <div class="small-viewport" aria-hidden="true" bind:clientHeight={smallViewport}></div>

  <ThemeWorkbenchToolbar {workbench} {controller} {layout} />
  {#if controller !== undefined}
    <ThemeWorkbenchDraftBar {controller} {workbench} />
  {/if}

  <main
    class="body"
    id="theme-builder-main"
    aria-labelledby="theme-builder-heading"
    tabindex="-1"
    style:--theme-pinned-preview={compact && pinPreview ? `${coveredHeight}px` : '0px'}
  >
    <div class="column column--tokens">
      <ThemeWorkbenchCatalogue {workbench} {layout} {controller} />
    </div>
    <div class="stack">
      <div
        class="column column--preview"
        class:pinned={pinPreview}
        bind:clientHeight={previewHeight}
      >
        <ThemeWorkbenchPreview {workbench} {layout} {previewPath} />
      </div>
      {#if !compact}
        <div class="column column--editor" data-scroll-region="editor">
          <ThemeWorkbenchEditor {workbench} {editor} {controller} />
        </div>
      {/if}
    </div>
  </main>

  {#if compact}
    <Drawer
      bind:open={() => workbench.editorSheetOpen, (next) => (workbench.editorSheetOpen = next)}
      bind:detent={
        () => workbench.editorSheetDetent,
        (next) => (workbench.editorSheetDetent = next ?? 'medium')
      }
      detents={['medium', 'large']}
      title={workbench.paletteOpen ? 'Create palette' : (selected?.name ?? 'Edit token')}
      placement="bottom"
      onExitComplete={() => {
        // However the sheet closed, the palette closes with it, once it has slid out of view.
        if (!workbench.editorSheetOpen) workbench.paletteOpen = false;
      }}
      {...workbench.sheetActions !== null || sheetHasNote ? { footer: sheetFooter } : {}}
    >
      <ThemeWorkbenchEditor {workbench} {editor} {controller} inSheet />
    </Drawer>
  {/if}

  {#if controller !== undefined}
    <ThemeChecksDrawer {workbench} {controller} {layout} />
  {/if}
</div>

{#snippet sheetFooter()}
  <div class="sheet-footer">
    {@render workbench.sheetActions?.()}
    {#if sheetHasNote}
      <div class="sheet-note"><ThemePreviewNote {workbench} place="sheet" /></div>
    {/if}
  </div>
{/snippet}

<style>
  .sheet-footer {
    display: grid;
    gap: 8px;
    inline-size: 100%;
  }
  /* Under Apply in the phone's editor sheet: a line of text, not a card inside the sheet. */
  .sheet-note {
    inline-size: 100%;
  }
  .sheet-note :global(.preview__stale) {
    margin: 0;
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
  }
  .workbench {
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr);
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
    min-height: 100dvh;
    color: var(--cinder-text-default);
    background: var(--cinder-surface-canvas);
  }
  /* Safari tints the strip behind the status bar with the body's color. On a phone the toolbar
     sits right under it, so it takes the toolbar's surface. Here and not in the route's layout,
     which the preview frame shares. */
  @media (max-width: 47.9375rem) {
    :global(html body) {
      background-color: var(--cinder-surface-raised);
    }
  }
  .workbench > :global(*) {
    min-width: 0;
  }
  .body,
  .stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    min-height: 0;
  }
  .column {
    min-width: 0;
    min-height: 0;
  }
  .column--tokens {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    background: var(--cinder-surface-raised);
  }
  .column--editor {
    background: var(--cinder-surface-raised);
  }
  /*
   * Below 768px the page scrolls and the preview strip comes first, pinned to the top. The stack
   * steps aside so the strip's sticky containing block is the whole body, not its own wrapper.
   */
  .stack {
    display: contents;
  }
  .column--preview {
    order: -1;
    z-index: 2;
    /*
     * The strip changes height when it expands. Anchoring on it would scroll the page by that
     * change and lose the person's place when it shrinks again, so anchor on the token list.
     */
    overflow-anchor: none;
  }
  @media (max-width: 767.98px) {
    .column--preview.pinned {
      position: sticky;
      inset-block-start: 0;
    }
  }
  /* The one start edge the app bar, the notices, the preview and the token list share. */
  .workbench {
    --theme-edge: 12px;
  }
  @media (max-width: 359.98px) {
    .workbench {
      --theme-edge: 8px;
    }
  }
  /* As tall as the viewport with the browser's toolbars showing; only ever measured. */
  .small-viewport {
    position: fixed;
    inset-block-start: 0;
    inline-size: 0;
    block-size: 100svh;
    visibility: hidden;
    pointer-events: none;
  }
  .skip-link {
    position: absolute;
    inset-inline-start: 8px;
    inset-block-start: -4rem;
    z-index: 10;
    padding: 8px 12px;
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-raised);
    color: var(--cinder-text-default);
  }
  .skip-link:focus {
    inset-block-start: 8px;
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
  /* Each column scrolls independently. With enlarged text or notices, let the toolbar
     scroll away before the pinned actions can crowd the fields out of the editor. */
  @media (min-width: 768px) {
    .workbench {
      height: 100dvh;
      min-height: 0;
      grid-template-rows: auto auto minmax(min(100dvh, 18rem), 1fr);
      overflow: auto;
    }
    .body {
      grid-row: 3;
      grid-template-columns: 296px minmax(0, 1fr);
    }
    .column--tokens {
      border-inline-end: 1px solid var(--cinder-border);
      overflow: clip;
    }
    .column--preview {
      order: 0;
      position: static;
      /* With enlarged text the frame's minimum and the bars outgrow the column; it scrolls then,
         as the other columns do, rather than losing the frame's bottom to the clipped page. */
      overflow: auto;
    }
    .stack {
      display: grid;
      /* A landscape phone can have less height left than the preview alone needs.
         Both panes keep usable space, and the stack can scroll to either one. */
      grid-template-rows: minmax(18rem, 48%) minmax(16rem, 1fr);
      overflow: auto;
    }
    .column--editor {
      /*
       * A containing block for the editor's visually hidden captions and table heads: without
       * one they are placed against the page, below the screen, and the whole page scrolls.
       */
      position: relative;
      overflow: auto;
      border-block-start: 1px solid var(--cinder-border);
    }
  }
  /* On a short tablet, stacking would leave only a heading or a sliver of the scene.
     Keep the same three scroll areas as a desktop, with narrower side columns. */
  @media (min-width: 1200px), (min-width: 768px) and (max-height: 680px) {
    .body {
      grid-template-columns: min(28%, 300px) minmax(0, 1fr) min(34%, 380px);
    }
    .stack {
      display: contents;
    }
    .column--editor {
      border-block-start: 0;
      border-inline-start: 1px solid var(--cinder-border);
    }
  }
  /* The checks drawer takes the token list's place: the column grows to the drawer's width (its
     `sm` size), so the drawer covers the list alone and never slices the preview beside it. */
  @media (min-width: 1200px) {
    .workbench[data-checks='open'] > .body {
      grid-template-columns: 22.5rem minmax(0, 1fr) min(34%, 380px);
    }
  }
</style>
