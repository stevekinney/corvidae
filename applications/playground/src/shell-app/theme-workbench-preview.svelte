<script module lang="ts">
  import { EVERYTHING_PREVIEW_ID, previewOptions } from './theme-preview-selection.ts';

  // The example inventory belongs to this bundle. Prepare it once, before hydration.
  const showOptions = previewOptions();
  // A phone's picker has no label above it, so its first choice says what it is a choice of.
  const phoneShowOptions = showOptions.map((option) =>
    option.value === EVERYTHING_PREVIEW_ID
      ? { ...option, triggerLabel: 'Preview everything' }
      : option,
  );
</script>

<script lang="ts">
  /*
   * The preview: the workbench's middle column, and a strip above the token list on a phone. Its
   * header picks what the preview shows (a scene category and an example) and the context it is
   * shown in (Light or Dark, and the motion preference); the trusted-fixture iframe fills the
   * rest. The component is the builder's side of the message channel. It sends the workbench
   * state to the frame whenever the preview revision changes, resends it when the frame announces
   * `ready` (a first load or a reload starts with an empty variable map), and records the frame's
   * acknowledgements and named rejections in the workbench state. Scene selection changes the
   * revision and nothing else; it never touches the selected token. The section carries the
   * latest revision and whether the frame has applied it, for anything that waits on the frame.
   */
  import {
    Button,
    Callout,
    Combobox,
    Popover,
    Segment,
    SegmentedControl,
  } from '@lostgradient/cinder';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Minimize2 from '@lucide/svelte/icons/minimize-2';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import { onMount, tick, untrack } from 'svelte';

  import {
    catalogueRowByPath,
    catalogueRowByProperty,
    describeValue,
  } from './theme-builder-catalogue.ts';
  import { resolveDerivedColors } from './theme-derived-swatches.ts';
  import { shippedSeed } from './theme-shipped-seed.ts';
  import { MARK_MILLISECONDS } from './theme-preview-change-marks.ts';
  import { ThemePreviewHost } from './theme-preview-host.ts';
  import { useWebFonts } from './theme-web-fonts-store.svelte.ts';
  import ThemeFindToggle from './theme-find-toggle.svelte';
  import ThemePreviewNote from './theme-preview-note.svelte';
  import {
    THEME_PREVIEW_MOTIONS,
    type ThemePreviewColorMode,
    type ThemePreviewMotion,
  } from './theme-preview-message.ts';
  import type { WorkbenchLayout } from './theme-workbench-layout.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    layout: WorkbenchLayout;
    previewPath?: string | undefined;
  };
  let { workbench, layout, previewPath }: Props = $props();

  let frame: HTMLIFrameElement | undefined = $state();
  /*
   * The server cannot know the width, so it renders the phone's buttons too and the stylesheet
   * hides them from 768px; once mounted, the layout decides. A phone's first paint then already
   * has them, and nothing shifts when the script reads the width.
   */
  let mounted = $state(false);
  /** A pick shows its first few tokens until this asks for the rest. */
  const FIRST_PICKED = 8;
  let showAllPicked = $state(false);
  let frameSource = $state<string>();
  let frameReady = $state(false);
  onMount(() => {
    mounted = true;
    // Reserve the frame in the server layout. Let the editor paint before the browser
    // starts styling a second document with every component in the catalog.
    let pending = requestAnimationFrame(() => {
      pending = requestAnimationFrame(() => {
        frameSource = initialSrc;
      });
    });
    return () => cancelAnimationFrame(pending);
  });
  const phone = $derived(layout === 'mobile' || !mounted);
  const wide = $derived(layout !== 'mobile' || !mounted);
  let settingsOpen = $state(false);
  $effect(() => {
    if (!phone) settingsOpen = false;
  });

  const MOTION_LABELS: Record<ThemePreviewMotion, string> = {
    default: 'Default',
    reduced: 'Reduced',
    'forced-reduced-motion': 'Always reduced',
  };

  // The initial scene is part of the frame URL; later changes arrive as messages, so the
  // frame is never reloaded by a scene change.
  const initialSrc = untrack(
    () =>
      `${previewPath ?? '/theme-builder/preview'}?scene=${encodeURIComponent(workbench.sceneId)}`,
  );

  const webFonts = useWebFonts();

  const host = new ThemePreviewHost({
    frameWindow: () => frame?.contentWindow ?? null,
    origin: typeof window === 'undefined' ? '' : window.location.origin,
    onReady: () => {
      frameReady = true;
      workbench.noteFrameLoading();
      sendCurrentState();
      // A reloaded frame starts with pick mode off.
      if (workbench.picking) host.pick(true);
    },
    onPicked: (message) => {
      if (message.cancelled) {
        workbench.picking = false;
        return;
      }
      // Only names the catalogue lists are offered, whatever the frame sent. Colors come first:
      // they are what someone pointing at a part most often means to change.
      const rows = message.properties.flatMap((property) => {
        const row = catalogueRowByProperty(property);
        return row === undefined ? [] : [row];
      });
      const paths = rows
        .map((row, index) => ({ row, index }))
        .toSorted(
          (a, b) =>
            Number(b.row.type === 'color') - Number(a.row.type === 'color') || a.index - b.index,
        )
        .map(({ row }) => row.path);
      showAllPicked = false;
      workbench.picked = { description: message.description, paths: [...new Set(paths)] };
    },
    onApplied: (message) =>
      workbench.noteApplied(message.revision, message.changedPlaces, message.contentHeight ?? null),
    onRejected: (message) =>
      workbench.noteRejected({ code: message.code, message: message.detail }),
  });

  function sendCurrentState(): void {
    // Nothing until the stored theme has opened (evaluated, or failed and fallen back): the
    // frame's first message is then the theme itself, and the frame waits for it rather than
    // showing Cinder's own colors first and the theme's a moment later.
    if (workbench.openedRevision === null) return;
    host.send({
      revision: workbench.revision,
      context: workbench.context,
      sceneId: workbench.sceneId,
      properties: workbench.properties,
      fonts: webFonts?.ready ?? [],
      restores: workbench.revision === workbench.restoredRevision,
    });
  }

  $effect(() => {
    window.addEventListener('message', host.handleEvent);
    return () => window.removeEventListener('message', host.handleEvent);
  });

  // Send on every revision, and once when the theme opens. The context, scene, and properties
  // are read untracked: the revision is the single signal that they changed.
  $effect(() => {
    void workbench.revision;
    void workbench.openedRevision;
    void frame;
    untrack(sendCurrentState);
  });

  // Loading or dropping a Google font is not an edit: it asks for a new revision of its own, so
  // the frame, which ignores a revision it has seen, takes the new list.
  let fontsSent: string | null = null;
  $effect(() => {
    const families = (webFonts?.ready ?? []).join('\n');
    untrack(() => {
      if (fontsSent !== null && families !== fontsSent) workbench.refreshPreview();
      fontsSent = families;
    });
  });

  /*
   * What an edit changed is said under the preview while its outlines show, then goes (UX audit
   * A6). A change that shows nothing here stays twice as long: it says where to look instead.
   */
  $effect(() => {
    const report = workbench.shownChangeReport;
    if (report === null) return;
    const timer = setTimeout(
      () => (workbench.changeReportFaded = report.revision),
      report.places > 0 ? MARK_MILLISECONDS : MARK_MILLISECONDS * 2,
    );
    return () => clearTimeout(timer);
  });

  // Pick mode follows the workbench; turning it off forgets the last pick.
  $effect(() => {
    const active = workbench.picking;
    void frame;
    untrack(() => {
      host.pick(active);
      if (!active) workbench.picked = null;
    });
  });

  /* A picked token is listed as the token list shows it: its swatch and its value here. */
  const values = $derived(
    workbench.properties.length > 0
      ? new Map(workbench.properties.map(({ name, value }) => [name, value]))
      : shippedSeed(workbench.context),
  );
  // Null, not undefined, once the finder's bar is gone: Svelte clears a bound element to null.
  let resolver = $state<HTMLElement | null>(null);
  let derivedColors = $state.raw<ReadonlyMap<string, string>>(new Map());
  $effect(() => {
    const swatches = resolver;
    const current = values;
    const properties = (workbench.picked?.paths ?? []).flatMap((path) => {
      const row = catalogueRowByPath(path);
      return row?.type === 'color' ? [row.cssProperty] : [];
    });
    if (swatches === null) return;
    swatches.style.colorScheme = workbench.context.colorMode;
    const scratch = swatches.ownerDocument.createElement('div');
    swatches.replaceChildren(scratch);
    derivedColors = resolveDerivedColors(scratch, current, properties);
  });

  /** Open a picked token in the editor, as the token list would, and stop picking. */
  function choosePicked(path: string): void {
    const row = catalogueRowByPath(path);
    if (row === undefined) return;
    workbench.groupId = row.group;
    workbench.selectToken(path);
    workbench.picking = false;
    if (layout === 'mobile') workbench.openEditorSheet();
  }

  function setColorMode(colorMode: ThemePreviewColorMode): void {
    workbench.setContext({ colorMode, motion: workbench.requestedContext.motion });
  }

  let pane = $state<HTMLElement | null>(null);
  /** Where the page was when the preview was enlarged from partway down it. */
  let place: number | null = null;

  /**
   * An enlarged preview is part of the page rather than pinned over it, so from partway down the
   * list it is brought into view, and shrinking it goes back to that place.
   */
  async function resizePreview(): Promise<void> {
    const enlarge = !workbench.previewExpanded;
    const from = window.scrollY;
    workbench.previewExpanded = enlarge;
    await tick();
    if (enlarge) {
      place = from;
      if ((pane?.getBoundingClientRect().top ?? 0) < 0) {
        pane?.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    } else if (place !== null) {
      window.scrollTo({ top: place, behavior: 'instant' });
      place = null;
    }
  }
</script>

<!--
  On a phone the note is a few words over the strip's lower edge, so it says only what the
  preview shows. While the editor sheet is open the note moves into it, under Apply
  (theme-workbench.svelte).
-->

<section
  bind:this={pane}
  class="preview"
  aria-labelledby="preview-heading"
  data-testid="preview-pane"
  data-layout={layout}
  data-expanded={workbench.previewExpanded ? 'true' : undefined}
  style:--_preview-content={workbench.previewContentHeight === null
    ? undefined
    : `${workbench.previewContentHeight + 2}px`}
  data-preview-revision={workbench.revision}
  data-preview-applied={workbench.previewIsStale ? 'false' : 'true'}
>
  <div class="preview__bar">
    <h2 id="preview-heading" class="sr-only">Preview</h2>
    <div class="preview__field">
      <Combobox
        id="theme-builder-preview-show"
        label="Show"
        presentation="picker"
        size="sm"
        placeholder="Everything"
        searchPlaceholder="Search components"
        options={phone ? phoneShowOptions : showOptions}
        maxVisibleOptions={showOptions.length}
        groupCountVisible={false}
        noMatchLabel={(query) => `No component matches “${query}”.`}
        value={workbench.sceneId}
        onValueChange={(next) => workbench.selectScene(next)}
      />
    </div>
    <!-- On a phone the finder sits beside the token search, and the context behind one button. -->
    {#if wide}
      <div class="preview__wide preview__find"><ThemeFindToggle {workbench} /></div>
      <div class="preview__wide">{@render contextControls()}</div>
    {/if}
    {#if phone}
      <div class="preview__phone">
        <Popover
          lazy
          bind:open={settingsOpen}
          label="Preview settings"
          placement="bottom-end"
          sheetBelow="768px"
          class="preview-settings"
        >
          {#snippet trigger()}
            <Button
              iconOnly
              label="Preview settings"
              title="Color mode and motion"
              variant="secondary"
              onclick={() => (settingsOpen = !settingsOpen)}
              data-testid="preview-settings"
            >
              <SlidersHorizontal size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          {/snippet}
          {@render contextControls()}
        </Popover>
        <!-- Its name says what it will do, so it carries no pressed state. -->
        <Button
          iconOnly
          label={workbench.previewExpanded ? 'Shrink preview' : 'Full preview'}
          variant="secondary"
          onclick={() => void resizePreview()}
          data-testid="toggle-preview-size"
        >
          {#if workbench.previewExpanded}
            <Minimize2 size={18} strokeWidth={1.75} aria-hidden="true" />
          {:else}
            <Maximize2 size={18} strokeWidth={1.75} aria-hidden="true" />
          {/if}
        </Button>
      </div>
    {/if}
  </div>
  {#snippet contextControls()}
    <div class="preview__context" role="group" aria-label="Preview context">
      <SegmentedControl
        id="theme-builder-color-mode"
        label="Color mode"
        selectionMode="single"
        density="toolbar"
        spacing="compact"
        overflow="select"
        value={workbench.requestedContext.colorMode}
        onValueChange={(next) => setColorMode(next as ThemePreviewColorMode)}
      >
        <Segment value="light">Light</Segment>
        <Segment value="dark">Dark</Segment>
      </SegmentedControl>
      <div class="preview__motion">
        <SegmentedControl
          id="theme-builder-motion"
          label="Motion"
          selectionMode="single"
          density="toolbar"
          spacing="compact"
          overflow="select"
          value={workbench.requestedContext.motion}
          onValueChange={(next) =>
            workbench.setContext({
              colorMode: workbench.requestedContext.colorMode,
              motion: next as ThemePreviewMotion,
            })}
        >
          {#each THEME_PREVIEW_MOTIONS as motion (motion)}
            <Segment value={motion}>{MOTION_LABELS[motion]}</Segment>
          {/each}
        </SegmentedControl>
      </div>
    </div>
  {/snippet}
  {#if workbench.preview.error !== null}
    <div class="preview__notes">
      {#if workbench.preview.appliedRevision === null}
        <Callout variant="danger" title="The preview can’t show this theme">
          Your theme is safe and you can keep editing it. Reload the page to try the preview again.
        </Callout>
      {:else}
        <Callout variant="danger" title="The preview can’t show your last change">
          It still shows the theme from before that change. Undo it, or try another value.
        </Callout>
      {/if}
    </div>
  {/if}
  <div class="preview__stage">
    <!--
      A typed value that is not applied yet: a valid one is previewed, an invalid one leaves the
      preview on the last valid revision. On a wide screen the note sits under the frame, which
      gives up the room: it covers none of the preview, and the frame's top stays where it was,
      so the scene never jumps while someone types. The phone's strip is too short to give any
      up, so there it lies over the strip's lower edge while it has something to say.
    -->
    <iframe
      bind:this={frame}
      class="preview__frame"
      class:preview__frame--refused={workbench.preview.error !== null &&
        workbench.preview.appliedRevision === null}
      title="Theme preview"
      src={frameSource}
      inert={!frameReady}
      data-testid="theme-preview-frame"
    ></iframe>
    {#if !frameReady}
      <div class="preview__loading" role="status">Loading the preview</div>
    {/if}
    {#if layout !== 'mobile'}
      <ThemePreviewNote {workbench} place="preview" />
    {:else if !workbench.editorSheetOpen}
      <ThemePreviewNote {workbench} place="strip" />
    {/if}
  </div>
  <!-- Under the frame, so neither the hint nor the list moves what is being pointed at. On a phone
       it lies over the token list, so the button just tapped stays where it was too. -->
  {#if workbench.picking}
    <div class="preview__pick" data-testid="pick-bar" bind:offsetHeight={workbench.pickBarHeight}>
      <div class="preview__pick-head">
        <div class="preview__pick-text" role="status">
          {#if workbench.picked === null && phone}
            Tap the preview to find its tokens
          {:else if workbench.picked === null}
            Choose part of the preview<span class="preview__pick-keys"
              >, or Tab to it and press Enter,</span
            > to see which tokens it uses.
          {:else if workbench.picked.paths.length === 0}
            {workbench.picked.description} uses no token of its own. Try the part around it.
          {:else}
            {workbench.picked.description} uses:
          {/if}
        </div>
        <Button variant="secondary" size="sm" onclick={() => (workbench.picking = false)}>
          Done
        </Button>
      </div>
      {#if workbench.picked !== null && workbench.picked.paths.length > 0}
        <ul class="preview__picked" aria-label="Tokens it uses">
          {#each showAllPicked ? workbench.picked.paths : workbench.picked.paths.slice(0, FIRST_PICKED) as path (path)}
            {@const row = catalogueRowByPath(path)}
            {@const value = row === undefined ? undefined : values.get(row.cssProperty)}
            {@const valueId = `picked-value-${path.replaceAll('.', '-')}`}
            <li>
              <button
                type="button"
                class="picked"
                aria-label={path}
                aria-describedby={valueId}
                onclick={() => choosePicked(path)}
              >
                <span>{path}</span>
                <span class="picked__value" id={valueId}>
                  {#if row?.type === 'color'}
                    {@const swatch = value?.includes('var(')
                      ? derivedColors.get(row.cssProperty)
                      : value}
                    <span
                      class="picked__swatch"
                      style:--swatch={swatch}
                      data-empty={swatch === undefined ? 'true' : undefined}
                      aria-hidden="true"
                    ></span>
                  {/if}
                  <span>{value === undefined ? '…' : describeValue(value)}</span>
                </span>
              </button>
            </li>
          {/each}
        </ul>
        {#if !showAllPicked && workbench.picked.paths.length > FIRST_PICKED}
          <div class="preview__pick-more">
            <Button variant="link" size="sm" onclick={() => (showAllPicked = true)}>
              Show all {workbench.picked.paths.length}
            </Button>
          </div>
        {/if}
      {/if}
      <div class="preview__resolver" bind:this={resolver} aria-hidden="true"></div>
    </div>
  {/if}
</section>

<style>
  /* The pane fills its column, and grows past it when its bars and the frame's minimum need more
     (enlarged text): the column then scrolls the whole pane, with nothing left outside it. */
  .preview {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: min-content;
    height: 100%;
  }
  .preview__bar {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 8px;
    padding: 8px var(--theme-edge, 12px);
    border-block-end: 1px solid var(--cinder-border);
    background: var(--cinder-surface-raised);
  }
  .preview__field {
    flex: 1 1 11rem;
    min-width: 8rem;
  }
  /* When the bar wraps, this group starts its row at the same edge as the fields above it. */
  .preview__context {
    display: flex;
    flex-wrap: wrap;
    max-inline-size: 100%;
    align-items: start;
    gap: 8px;
  }
  /* Motion measures its parent to choose between segments and a select. Give it only the
     space left beside Color mode, and the full width when it wraps onto a row of its own. */
  .preview__motion {
    display: flex;
    /* An explicit width lets the picker grow back into segments after a resize. */
    flex: 1 1 auto;
    inline-size: 15rem;
    min-inline-size: 0;
    max-inline-size: 100%;
  }
  @media (min-width: 768px) and (max-width: 1199.98px) and (max-height: 680px) {
    .preview__bar {
      padding: 12px;
    }
    .preview__field {
      flex: 1 1 8rem;
      max-width: 100%;
    }
    .preview__context {
      flex: 1 1 100%;
      min-width: 0;
    }
    .preview__motion {
      inline-size: 8rem;
    }
    .preview__stage .preview__frame {
      min-height: 8rem;
    }
  }
  .preview__notes {
    display: grid;
    gap: 8px;
    padding: var(--theme-edge, 12px);
  }
  /* With no theme to show, the frame would go on saying it is loading under a notice that says it
     cannot. */
  .preview__frame--refused {
    visibility: hidden;
  }
  /* Under the frame: what to do beside Done, then the tokens a pick named, as the list shows
     them. It scrolls by itself, so a long pick never crowds out the preview. */
  .preview__pick {
    position: relative;
    max-block-size: min(16rem, 30svh);
    overflow: auto;
    border-block-start: 1px solid var(--cinder-border);
    font-size: var(--cinder-text-sm);
  }
  /* A finger has no Tab or Enter. */
  @media (pointer: coarse) {
    .preview__pick-keys {
      display: none;
    }
  }
  .preview__pick-head {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-2) var(--theme-edge, 12px);
  }
  .preview__pick-text {
    flex: 1 1 auto;
    min-width: 0;
  }
  .preview__picked {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .picked {
    display: grid;
    gap: 2px;
    width: 100%;
    padding: var(--cinder-space-1-5, 6px) var(--theme-edge, 12px);
    border: 0;
    background: transparent;
    color: var(--cinder-text-default);
    font: inherit;
    overflow-wrap: anywhere;
    text-align: start;
    cursor: pointer;
  }
  @media (hover: hover) {
    .picked:hover {
      background: var(--cinder-surface-hover);
    }
  }
  .picked:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }
  .picked__value {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--cinder-text-muted);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
  }
  .picked__swatch {
    flex: none;
    width: 14px;
    height: 14px;
    border: 1px solid var(--cinder-border);
    background:
      linear-gradient(var(--swatch), var(--swatch)),
      repeating-conic-gradient(var(--cinder-checker-tile) 0 25%, var(--cinder-checker-base) 0 50%) 0
        0 / 6px 6px;
  }
  .picked__swatch[data-empty='true'] {
    border-style: dashed;
    background: none;
  }
  .preview__pick-more {
    padding: 0 var(--theme-edge, 12px) var(--cinder-space-2);
  }
  .preview__resolver {
    position: absolute;
    inline-size: 0;
    block-size: 0;
    overflow: hidden;
    visibility: hidden;
  }
  .preview__stage {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 8px;
    flex: 1 1 auto;
    min-height: 0;
    padding: 12px;
    background: var(--cinder-surface-inset);
  }
  .preview__loading {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    pointer-events: none;
  }
  .preview :global(.preview__stale) {
    flex: none;
    margin: 0;
    padding: 6px 10px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-raised);
    box-shadow: var(--cinder-shadow-sm);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
    text-align: center;
  }
  .preview__frame {
    display: block;
    flex: 1 1 auto;
    width: 100%;
    min-height: 16rem;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-canvas);
  }
  /* Centered on the picker beside it, which touch makes the taller of the two. */
  .preview__find {
    display: grid;
    align-items: center;
    block-size: var(--cinder-control-height-sm);
  }
  /*
   * The phone rules key on the same breakpoint as `theme-workbench-layout.ts`, not on
   * `data-layout`: the server renders before anything knows the width, so a phone's first paint
   * must already be the phone layout, or the page shifts when the script catches up.
   */
  .preview__phone {
    display: none;
  }
  @media (max-width: 767.98px) {
    /* A phone shows the preview as a strip above the list; expanded, it takes most of the screen. */
    .preview {
      height: auto;
    }
    .preview__field {
      flex-basis: 0;
      min-width: 0;
    }
    /* One row: what the preview shows, how it shows it, and how much of the screen it takes. Its
       own words say what the picker is for, so the label is for assistive technology only. */
    .preview__bar {
      flex-wrap: nowrap;
      border-block-end: 0;
      padding-block-end: 0;
      background: var(--cinder-surface-inset);
    }
    .preview__field :global(label) {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .preview__wide {
      display: none;
    }
    .preview__phone {
      /* As tall as the picker beside them, not a touch Button's smaller painted size. */
      --_cinder-painted-height-md: var(--cinder-control-height-md);
      display: flex;
      flex: none;
      gap: 8px;
    }
    /* A touch Button reads its height token, not the painted height above. */
    @media (any-pointer: coarse) {
      .preview__phone {
        --cinder-button-height-md: var(--cinder-control-height-md);
      }
    }
    /* These settings change the preview, so the sheet that holds them leaves it in plain sight and
       dims only the list behind it. */
    :global(.cinder-drawer:has(.preview-settings)::backdrop) {
      background: linear-gradient(transparent 45svh, var(--cinder-overlay-backdrop) 60svh);
      backdrop-filter: none;
    }
    .preview__frame {
      flex: none;
      /* The pinned strip, its row of controls included, takes at most 40% of the small viewport. */
      height: clamp(6rem, calc(40svh - 4.75rem), 11rem);
      min-height: 0;
    }
    .preview[data-expanded='true'] .preview__frame {
      /* The app bar, its own controls and some of the list take 16rem. The button that shrinks it again has to stay
         above Safari's own toolbar, which swallows taps in the strip it covers. A page shorter
         than that gets no more than it fills. */
      height: clamp(14rem, var(--_preview-content, 100svh), max(14rem, calc(100svh - 16rem)));
    }
    .preview__stage {
      padding: 8px var(--theme-edge, 12px);
    }
    /* Over the strip's lower edge, where nothing below it moves as it comes and goes. */
    .preview :global(.preview__stale) {
      position: absolute;
      inset-block-end: 16px;
      inset-inline: 0;
      inline-size: fit-content;
      max-inline-size: calc(100% - 48px);
      margin-inline: auto;
      padding: 4px 10px;
      font-size: var(--cinder-text-xs);
      pointer-events: none;
    }
    .preview__stage {
      border-block-end: 1px solid var(--cinder-border);
    }
    /* Painted, or the list would show through its words. */
    .preview__pick {
      position: absolute;
      inset-block-start: 100%;
      inset-inline: 0;
      z-index: 1;
      border-block-start: 0;
      border-block-end: 1px solid var(--cinder-border);
      background: var(--cinder-surface-inset);
      box-shadow: var(--cinder-shadow-md);
    }
  }
  /* The clipped heading starts at the trailing edge, clear of both rows of controls. */
  .preview__bar {
    position: relative;
  }
  .sr-only {
    font: inherit;
    position: absolute;
    inset-block-start: 0;
    inset-inline-end: 0;
    width: 1px;
    height: 1px;
    margin: 0;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
