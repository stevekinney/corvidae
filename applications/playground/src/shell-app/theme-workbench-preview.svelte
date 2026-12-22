<script module lang="ts">
  import { previewOptions } from './theme-preview-selection.ts';

  // The example inventory belongs to this bundle. Prepare it once, before hydration.
  const showOptions = previewOptions();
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
    Segment,
    SegmentedControl,
    Select,
  } from '@lostgradient/cinder';
  import Crosshair from '@lucide/svelte/icons/crosshair';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Minimize2 from '@lucide/svelte/icons/minimize-2';
  import { onMount, untrack } from 'svelte';

  import { catalogueRowByPath, catalogueRowByProperty } from './theme-builder-catalogue.ts';
  import { MARK_MILLISECONDS } from './theme-preview-change-marks.ts';
  import { ThemePreviewHost } from './theme-preview-host.ts';
  import { useWebFonts } from './theme-web-fonts-store.svelte.ts';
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
   * The server cannot know the width, so it renders the phone's size bar too and the stylesheet
   * hides it from 768px; once mounted, the layout decides. A phone's first paint then already
   * has the bar, and nothing shifts when the script reads the width.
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
  const sizeBar = $derived(layout === 'mobile' || !mounted);

  const MOTION_LABELS: Record<ThemePreviewMotion, string> = {
    default: 'Default motion',
    reduced: 'Reduced motion',
    'forced-reduced-motion': 'Forced reduced motion',
  };
  const motionOptions = THEME_PREVIEW_MOTIONS.map((value) => ({
    value,
    label: MOTION_LABELS[value],
  }));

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
    onApplied: (message) => workbench.noteApplied(message.revision, message.changedPlaces),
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

  /** Open a picked token in the editor, as the token list would, and stop picking. */
  function choosePicked(path: string): void {
    const row = catalogueRowByPath(path);
    if (row === undefined) return;
    workbench.groupId = row.group;
    workbench.selectToken(path);
    workbench.picking = false;
    if (layout === 'mobile') workbench.openEditorSheet({ takeFocus: true });
  }

  function setColorMode(colorMode: ThemePreviewColorMode): void {
    workbench.setContext({ colorMode, motion: workbench.requestedContext.motion });
  }
</script>

<!--
  On a phone the note shares one line with Full preview, and a second line went under the
  editor sheet, so it says only what the preview shows. While the sheet is open the note moves
  into it, under Apply (theme-workbench.svelte): from the top of the page the half-height sheet
  covers this line.
-->

<section
  class="preview"
  aria-labelledby="preview-heading"
  data-testid="preview-pane"
  data-layout={layout}
  data-expanded={workbench.previewExpanded ? 'true' : undefined}
  data-preview-revision={workbench.revision}
  data-preview-applied={workbench.previewIsStale ? 'false' : 'true'}
>
  <div class="preview__bar">
    <h2 id="preview-heading" class="sr-only">Preview</h2>
    <div class="preview__field preview__field--wide">
      <Combobox
        id="theme-builder-preview-show"
        aria-label="Show"
        presentation="picker"
        size="sm"
        placeholder="Everything"
        searchPlaceholder="Search components"
        options={showOptions}
        maxVisibleOptions={showOptions.length}
        groupCountVisible={false}
        noMatchLabel={(query) => `No component matches “${query}”.`}
        value={workbench.sceneId}
        onValueChange={(next) => workbench.selectScene(next)}
      />
    </div>
    <!-- On phones the same action sits beside Full preview under the scene. -->
    {#if layout !== 'mobile' || !mounted}
      <div class="preview__find">{@render findToggle()}</div>
    {/if}
    <div class="preview__context" role="group" aria-label="Preview context">
      <SegmentedControl
        id="theme-builder-color-mode"
        label="Color mode"
        labelVisible={false}
        selectionMode="single"
        size="sm"
        value={workbench.requestedContext.colorMode}
        onValueChange={(next) => setColorMode(next as ThemePreviewColorMode)}
      >
        <Segment value="light">Light</Segment>
        <Segment value="dark">Dark</Segment>
      </SegmentedControl>
      <div class="preview__field">
        <Select
          id="theme-builder-motion"
          label="Motion"
          labelVisible={false}
          size="sm"
          options={motionOptions}
          value={workbench.requestedContext.motion}
          onchange={(event) =>
            workbench.setContext({
              colorMode: workbench.requestedContext.colorMode,
              motion: event.currentTarget.value as ThemePreviewMotion,
            })}
        />
      </div>
    </div>
  </div>
  {#snippet findToggle()}
    <Button
      variant="secondary"
      size="sm"
      aria-pressed={workbench.picking}
      onclick={() => (workbench.picking = !workbench.picking)}
      data-testid="find-token"
    >
      <Crosshair size={16} strokeWidth={1.75} aria-hidden="true" />
      Find a token
    </Button>
  {/snippet}
  {#if workbench.picking}
    <div class="preview__pick" data-testid="pick-bar">
      <div class="preview__pick-text" role="status">
        {#if workbench.picked === null}
          Click part of the preview, or Tab to it and press Enter, to see which tokens it uses.
        {:else if workbench.picked.paths.length === 0}
          {workbench.picked.description} uses no token of its own. Try the part around it.
        {:else}
          {workbench.picked.description} uses:
        {/if}
      </div>
      {#if workbench.picked !== null && workbench.picked.paths.length > 0}
        <ul class="preview__picked" aria-label="Tokens it uses">
          {#each showAllPicked ? workbench.picked.paths : workbench.picked.paths.slice(0, FIRST_PICKED) as path (path)}
            <li>
              <Button variant="ghost" size="sm" onclick={() => choosePicked(path)}>{path}</Button>
            </li>
          {/each}
          {#if !showAllPicked && workbench.picked.paths.length > FIRST_PICKED}
            <li>
              <Button variant="link" size="sm" onclick={() => (showAllPicked = true)}>
                Show all {workbench.picked.paths.length}
              </Button>
            </li>
          {/if}
        </ul>
      {/if}
      <Button variant="secondary" size="sm" onclick={() => (workbench.picking = false)}>Done</Button
      >
    </div>
  {/if}
  {#if workbench.preview.error !== null}
    <div class="preview__notes">
      <Callout variant="danger" title="Preview kept at the last valid revision">
        {workbench.preview.error.code}: {workbench.preview.error.message}
      </Callout>
    </div>
  {/if}
  <div class="preview__stage">
    <!--
      A typed value that is not applied yet: a valid one is previewed, an invalid one leaves the
      preview on the last valid revision. On a wide screen the note sits under the frame, which
      gives up the room: it covers none of the preview, and the frame's top stays where it was,
      so the scene never jumps while someone types. The phone's strip is too short, so there it
      sits in the bar under the strip.
    -->
    <iframe
      bind:this={frame}
      class="preview__frame"
      title="Theme preview"
      src={frameSource}
      inert={!frameReady}
      data-testid="theme-preview-frame"
    ></iframe>
    {#if !frameReady}
      <div class="preview__loading" role="status">Loading the preview</div>
    {/if}
    {#if layout !== 'mobile'}
      <ThemePreviewNote {workbench} short={false} />
    {/if}
  </div>
  <!-- Under the strip it grows, where the eye already is, and with room for a word. -->
  {#if sizeBar}
    <div class="preview__size">
      {#if layout === 'mobile' && !workbench.previewNoteInSheet}
        <ThemePreviewNote {workbench} short />
      {/if}
      {@render findToggle()}
      <Button
        variant="secondary"
        size="sm"
        aria-pressed={workbench.previewExpanded}
        onclick={() => (workbench.previewExpanded = !workbench.previewExpanded)}
        data-testid="toggle-preview-size"
      >
        {#if workbench.previewExpanded}
          <Minimize2 size={16} strokeWidth={1.75} aria-hidden="true" />
        {:else}
          <Maximize2 size={16} strokeWidth={1.75} aria-hidden="true" />
        {/if}
        Full preview
      </Button>
    </div>
  {/if}
</section>

<style>
  /* The pane fills its column, and grows past it when its bars and the frame's minimum need more
     (enlarged text): the column then scrolls the whole pane, with nothing left outside it. */
  .preview {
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
    padding: 8px 12px;
    border-block-end: 1px solid var(--cinder-border);
    background: var(--cinder-surface-raised);
  }
  .preview__field {
    flex: 0 1 11rem;
    min-width: 8rem;
  }
  .preview__field--wide {
    flex-basis: 14rem;
  }
  /* When the bar wraps, this group starts its row at the same edge as the fields above it. */
  .preview__context {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  @media (min-width: 768px) and (max-width: 1199.98px) and (max-height: 680px) {
    .preview__bar {
      padding: 12px;
    }
    .preview__field--wide {
      flex: 1 1 8rem;
      max-width: 100%;
    }
    .preview__context {
      flex: 1 1 100%;
      flex-wrap: wrap;
      min-width: 0;
    }
    .preview__context .preview__field {
      flex: 1 1 8rem;
      min-width: 0;
    }
    .preview__stage .preview__frame {
      min-height: 8rem;
    }
  }
  .preview__notes {
    display: grid;
    gap: 8px;
    padding: 8px 12px 0;
  }
  /* One flat row under the bar: what to do, then the tokens a pick named, then Done. */
  .preview__pick {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    padding: 8px 12px;
    border-block-end: 1px solid var(--cinder-border);
    font-size: var(--cinder-text-sm);
  }
  .preview__pick-text {
    flex: 1 1 16rem;
    min-width: 0;
  }
  .preview__picked {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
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
  /*
   * The phone rules key on the same breakpoint as `theme-workbench-layout.ts`, not on
   * `data-layout`: the server renders before anything knows the width, so a phone's first paint
   * must already be the phone layout, or the page shifts when the script catches up.
   */
  .preview__size {
    display: none;
  }
  @media (max-width: 767.98px) {
    /* A phone shows the preview as a strip above the list; expanded, it takes most of the screen. */
    .preview {
      height: auto;
    }
    .preview__bar {
      padding: 8px;
    }
    /*
     * A native select cannot wrap its choice, and a percentage-wide select adds nothing to its
     * field's minimum width, so the fields keep their 8rem floor and wrap onto rows of their
     * own rather than shrink. An example's name is the longest choice, so it always has a row.
     */
    .preview__field {
      flex: 1 1 9rem;
      max-width: 100%;
    }
    .preview__field--wide {
      flex-basis: 100%;
    }
    .preview__context {
      flex-wrap: wrap;
      max-width: 100%;
    }
    .preview__find {
      display: none;
    }
    .preview__frame {
      /* The strip sets the frame's size, and the scaled frame below relies on it exactly. */
      flex: none;
      height: 11rem;
      min-height: 0;
    }
    .preview[data-expanded='true'] .preview__frame {
      height: 70dvh;
    }
    .preview__stage {
      padding: 8px;
    }
    /* In the bar under the strip: a line of text beside Full preview, not a floating card. */
    .preview :global(.preview__stale) {
      position: static;
      flex: 1 1 auto;
      min-width: 0;
      padding: 0;
      border: 0;
      background: none;
      box-shadow: none;
      font-size: var(--cinder-text-xs);
      text-align: start;
    }
    /*
     * At real size the strip shows only the top of a scene, often a form with no accent in
     * view, so an edit seemed to change nothing. Collapsed, it shows the scene at half scale:
     * twice the width and height laid out, drawn into the same strip, so the scene's controls
     * are in view. Full preview shows it at real size.
     */
    .preview:not([data-expanded='true']) .preview__stage {
      height: calc(11rem + 16px);
      overflow: clip;
    }
    .preview:not([data-expanded='true']) .preview__frame {
      width: 200%;
      height: 22rem;
      transform: scale(0.5);
      transform-origin: 0 0;
    }
    /* The strip is pinned over the token list, so every part of it paints, this row included. */
    .preview__size {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 0 8px 8px;
      border-block-end: 1px solid var(--cinder-border);
      background: var(--cinder-surface-inset);
    }
    .preview__context {
      margin-inline-start: 0;
      flex: 1 1 100%;
      justify-content: space-between;
    }
  }
  /* The clipped heading starts at the trailing edge, clear of both rows of controls. */
  .preview__bar {
    position: relative;
  }
  .sr-only {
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
