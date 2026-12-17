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
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import Minimize2 from '@lucide/svelte/icons/minimize-2';
  import { onMount, untrack } from 'svelte';

  import { ThemePreviewHost } from './theme-preview-host.ts';
  import {
    THEME_PREVIEW_MOTIONS,
    type ThemePreviewColorMode,
    type ThemePreviewMotion,
  } from './theme-preview-message.ts';
  import { EVERYTHING_PREVIEW_ID, previewOptions } from './theme-preview-selection.ts';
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
  onMount(() => {
    mounted = true;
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

  // Everything, then the scenes the checks use, then every component that has examples.
  const showOptions = previewOptions();

  /** What the latest edit changed in the view, once the frame has drawn that very revision. */
  const report = $derived(
    workbench.changeReport !== null &&
      workbench.changeReport.revision === workbench.revision &&
      workbench.openedRevision !== null &&
      workbench.changeReport.revision > workbench.openedRevision
      ? workbench.changeReport
      : null,
  );
  const placesText = (count: number): string => `${count} ${count === 1 ? 'place' : 'places'}`;
  // The initial scene is part of the frame URL; later changes arrive as messages, so the
  // frame is never reloaded by a scene change.
  const initialSrc = untrack(
    () =>
      `${previewPath ?? '/theme-builder/preview'}?scene=${encodeURIComponent(workbench.sceneId)}`,
  );

  const host = new ThemePreviewHost({
    frameWindow: () => frame?.contentWindow ?? null,
    origin: typeof window === 'undefined' ? '' : window.location.origin,
    onReady: () => {
      workbench.noteFrameLoading();
      sendCurrentState();
    },
    onApplied: (message) => workbench.noteApplied(message.revision, message.changedPlaces),
    onRejected: (message) =>
      workbench.noteRejected({ code: message.code, message: message.detail }),
  });

  function sendCurrentState(): void {
    host.send({
      revision: workbench.revision,
      context: workbench.context,
      sceneId: workbench.sceneId,
      properties: workbench.properties,
    });
  }

  $effect(() => {
    window.addEventListener('message', host.handleEvent);
    return () => window.removeEventListener('message', host.handleEvent);
  });

  // Send on every revision. The context, scene, and properties are read untracked: the
  // revision is the single signal that they changed.
  $effect(() => {
    void workbench.revision;
    void frame;
    untrack(sendCurrentState);
  });

  function setColorMode(colorMode: ThemePreviewColorMode): void {
    workbench.setContext({ colorMode, motion: workbench.requestedContext.motion });
  }
</script>

<!--
  On a phone the note shares one line with Full preview, and a second line went under the
  editor sheet, so it says only what the preview shows; Apply sits in view in the sheet.
-->
{#snippet pendingNote(short: boolean)}
  {#if workbench.livePreview}
    <p class="preview__stale" data-testid="live-preview" role="status">
      {short ? 'Previewing your value' : 'Previewing your value. Press Enter or Apply to keep it.'}
    </p>
  {:else if workbench.previewIsLastValid}
    <p class="preview__stale" data-testid="stale-preview" role="status">
      {short ? 'Not applied yet' : 'Not applied yet. Press Enter or Apply to see your value here.'}
    </p>
  {:else if report !== null}
    <p class="preview__stale" data-testid="change-report" data-places={report.places} role="status">
      {#if report.places > 0}
        {short
          ? `Changed ${placesText(report.places)}`
          : `Changed ${placesText(report.places)} in the preview, outlined for a moment.`}
      {:else}
        {short
          ? 'Not shown in this view'
          : workbench.sceneId === EVERYTHING_PREVIEW_ID
            ? 'This change does not show in Everything. Choose a component under Show to see it.'
            : 'This change does not show here. Choose Everything or another component under Show.'}
      {/if}
    </p>
  {/if}
{/snippet}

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
        label="Show"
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
  {#if workbench.proposalPreview || workbench.preview.error !== null}
    <div class="preview__notes">
      {#if workbench.proposalPreview}
        <Callout variant="info" title="Previewing a proposal" data-testid="proposal-preview-note">
          This preview shows the proposal in the {workbench.context.colorMode} color mode. Nothing is
          applied until you choose Apply.
        </Callout>
      {/if}
      {#if workbench.preview.error !== null}
        <Callout variant="danger" title="Preview kept at the last valid revision">
          {workbench.preview.error.code}: {workbench.preview.error.message}
        </Callout>
      {/if}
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
      src={initialSrc}
      data-testid="theme-preview-frame"
    ></iframe>
    {#if layout !== 'mobile'}
      {@render pendingNote(false)}
    {/if}
  </div>
  <!-- Under the strip it grows, where the eye already is, and with room for a word. -->
  {#if sizeBar}
    <div class="preview__size">
      {#if layout === 'mobile'}
        {@render pendingNote(true)}
      {/if}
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
  .preview__notes {
    display: grid;
    gap: 8px;
    padding: 8px 12px 0;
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
  .preview__stale {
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
    .preview__stale {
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
  /*
   * Pinned to the bar's top corner: left to its static place, a bar that aligns to the end put
   * the hidden heading's text under the light and dark switch.
   */
  .preview__bar {
    position: relative;
  }
  .sr-only {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
