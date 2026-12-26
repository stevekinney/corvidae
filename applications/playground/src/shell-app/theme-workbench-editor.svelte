<script lang="ts">
  /*
   * The editor: the workbench's end column (and the phone's editor sheet). It names the selected
   * token once, with its path, CSS property (copyable) and type, then renders the token's value
   * editor (COR-489 foundations, COR-263 colors, COR-488 composites). Under the editor sit the
   * tools for the token's family: the scale presets for a spacing or radius step, the typography
   * specimen for a type token, and a reset for the whole family. References and the source
   * disclosure come last. When the palette generator is open, it takes the editor's place.
   */
  import { Button } from '@lostgradient/cinder';

  import { backIcon, resetIcon, showIcon } from './theme-action-icons.svelte';
  import { tick, type Snippet } from 'svelte';

  import {
    catalogueRowByPath,
    startingSelection,
    type CatalogueRow,
  } from './theme-builder-catalogue.ts';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import ThemeCodeText from './theme-code-text.svelte';
  import { editableState } from './theme-draft-types.ts';
  import { resetState } from './theme-draft.ts';
  import { setReviewHost } from './theme-editor-actions.svelte';
  import ThemePalettePanel from './theme-palette-panel.svelte';
  import { anchoredFamily } from './theme-palette-proposal.ts';
  import ThemeScalePresets from './theme-scale-presets.svelte';
  import { firstSentence } from './theme-token-edit.ts';
  import { editorForToken } from './theme-token-editors.ts';
  import ThemeTypographySpecimen from './theme-typography-specimen.svelte';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    editor?: Snippet<[ThemeWorkbenchState]> | undefined;
    controller?: ThemeBuilderController | undefined;
    /** In the phone's sheet, whose title already names the token, the name heading is hidden. */
    inSheet?: boolean;
  };
  let { workbench, editor, controller, inSheet = false }: Props = $props();

  // A review opened anywhere in here pins its own Apply where the editor's Apply is.
  setReviewHost({
    get workbench() {
      return workbench;
    },
    get inSheet() {
      return inSheet;
    },
  });

  const row = $derived(catalogueRowByPath(workbench.selectedTokenPath));
  /** The token the builder opens on, the brand color: the first change most people make. */
  const STARTING_PATH = startingSelection().path;

  /**
   * The foundation families: each resets every override under its path prefixes as one
   * transaction. A token outside them resets its first path segment.
   */
  const FAMILIES: readonly { label: string; prefixes: readonly string[]; scale?: string }[] = [
    { label: 'spacing', prefixes: ['space'], scale: 'spacing' },
    { label: 'radius', prefixes: ['radius'], scale: 'radius' },
    { label: 'typography', prefixes: ['font', 'leading', 'tracking', 'type'] },
    { label: 'motion', prefixes: ['motion', 'ease'] },
  ];

  function familyOf(current: CatalogueRow): {
    label: string;
    prefixes: readonly string[];
    scale?: string;
  } {
    const head = current.path.split('.')[0]!;
    const family =
      current.component === null
        ? FAMILIES.find((entry) => entry.prefixes.includes(head))
        : undefined;
    return family ?? { label: current.component ?? head, prefixes: [current.component ?? head] };
  }

  const family = $derived(row === undefined ? undefined : familyOf(row));

  const familyChanged = $derived(
    family !== undefined &&
      [...(controller?.changedPaths ?? [])].some((path) =>
        family.prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}.`)),
      ),
  );

  async function resetFamily(): Promise<void> {
    const draft = controller?.draft;
    if (controller === undefined || draft === null || draft === undefined || family === undefined) {
      return;
    }
    let state = editableState(draft.envelope);
    for (const prefix of family.prefixes) state = resetState(state, { kind: 'category', prefix });
    await controller.commit({ kind: 'reset', label: `Reset ${family.label}`, state });
  }

  /** Bring the scale's presets to the top of the inspector and focus the first preset. */
  function showPresets(scale: string): void {
    const section = document.querySelector<HTMLElement>(`[data-testid="presets-${scale}"]`);
    section?.scrollIntoView({ block: 'start' });
    section?.querySelector<HTMLElement>('[role="group"] button')?.focus({ preventScroll: true });
  }

  /** Back to originating token: reselect it, then return focus to its disclosure trigger. */
  async function backToOrigin(): Promise<void> {
    const origin = workbench.returnToOrigin();
    if (origin === null) return;
    if (controller !== undefined) {
      controller.announcement = `Showing ${origin}, where you started.`;
    }
    await tick();
    const base = `theme-source-${origin.replaceAll('.', '-')}`;
    document.getElementById(`${base}-header`)?.focus();
  }
</script>

<section
  class="editor"
  class:editor--sheet={inSheet}
  aria-labelledby="editor-heading"
  data-testid="editor-slot"
>
  {#if controller !== undefined && workbench.paletteOpen}
    <h2 id="editor-heading" class="sr-only">Palette generator</h2>
    <ThemePalettePanel
      {controller}
      {workbench}
      {inSheet}
      onClose={() => {
        // The phone's sheet closes and takes the palette with it; a column shows the token again.
        if (inSheet) workbench.editorSheetOpen = false;
        else workbench.paletteOpen = false;
      }}
    />
  {:else if row === undefined}
    <h2 id="editor-heading" class="sr-only">Selected token</h2>
    <p class="muted">Choose a token to edit it.</p>
  {:else}
    <!-- Outside the header, so it can stay at the top of the column while the rest scrolls. -->
    <h2
      id="editor-heading"
      class="editor__title"
      class:sr-only={inSheet}
      data-testid="selected-token-name"
      tabindex="-1"
    >
      {row.name}
    </h2>
    <header class="editor__header">
      {#snippet pathFact()}
        <div>
          <dt>Path</dt>
          <dd><code data-testid="selected-token-path">{row.path}</code></dd>
        </div>
      {/snippet}
      {#if row.path === STARTING_PATH}
        <!-- The phone's list says this beside the button that opens the sheet, and the picker needs
             the room. -->
        <p class="editor__start" class:sr-only={inSheet} data-testid="start-here">
          Your brand color appears on primary buttons, checked boxes and selected tabs.
        </p>
      {/if}
      <!-- What the token is for comes first, then its path, which is how the list names it. The
           CSS property and type are for someone wiring the theme into code: they are in the
           editor's Advanced section, last, so the value editor starts higher (UX audit B4). -->
      {#if row.path !== STARTING_PATH && row.description !== ''}
        <p class="muted"><ThemeCodeText text={firstSentence(row.description)} /></p>
      {/if}
      <!-- The phone's half-height sheet has room for the value only without the path, which its
           Advanced section shows instead; the list row and the sheet's title name the token. -->
      <dl class="editor__facts" class:sr-only={inSheet}>{@render pathFact()}</dl>
      {#if family?.scale !== undefined && controller !== undefined && editor === undefined}
        <!-- The presets that change the whole scale sit below this token's own editor, where a
             person looking to make every corner rounder did not find them. -->
        <div>
          <Button
            label={`Change every ${family.label} step at once`}
            leadingIcon={showIcon}
            variant="secondary"
            size="sm"
            onclick={() => showPresets(family.scale!)}
          />
        </div>
      {/if}
      {#if workbench.originTokenPath !== null && workbench.originTokenPath !== workbench.selectedTokenPath}
        <div>
          <Button
            label="Back to originating token"
            leadingIcon={backIcon}
            aria-label={`Back to originating token ${workbench.originTokenPath}`}
            variant="secondary"
            size="sm"
            onclick={() => void backToOrigin()}
          />
        </div>
      {/if}
    </header>

    {#if editor !== undefined}
      {@render editor(workbench)}
    {:else if controller !== undefined}
      {#key row.path}
        {@const Editor = editorForToken(row)}
        <Editor {controller} {workbench} {row} compact={inSheet} />
      {/key}
      {#if family !== undefined}
        <div class="editor__family" data-testid="family-tools">
          {#if family.scale !== undefined}
            <ThemeScalePresets
              {controller}
              {workbench}
              scale={family.scale}
              label={family.label === 'spacing' ? 'Spacing' : 'Radius'}
              {inSheet}
            />
          {/if}
          {#if family.label === 'typography'}
            <ThemeTypographySpecimen {controller} />
          {/if}
          <!-- A family's main color has its own Reset for the whole family already. -->
          {#if anchoredFamily(row.path) === undefined}
            <div>
              <Button
                label={`Reset all ${family.label.replaceAll('-', ' ')} tokens`}
                leadingIcon={resetIcon}
                variant="secondary"
                size="sm"
                disabled={!familyChanged}
                onclick={() => void resetFamily()}
              />
            </div>
          {/if}
        </div>
      {/if}
    {:else}
      <p class="muted">Value editors appear once the theme has loaded.</p>
    {/if}
  {/if}
</section>

<style>
  .editor {
    display: grid;
    align-content: start;
    gap: 16px;
    min-width: 0;
    padding: 16px var(--theme-edge, 12px);
    overflow-wrap: anywhere;
    /* The surface the editor sits on, for a pinned row inside it to cover what scrolls beneath:
       the inspector column and the phone's modal sheet are both raised. */
    --_theme-editor-surface: var(--cinder-surface-raised);
  }
  .editor--sheet {
    /* The drawer body already insets its content to the title's edge; the editor's own padding
       doubled it to 36px a side, which wrapped Apply and Reset onto two rows at 320px. */
    padding: 0;
  }
  .editor__header {
    display: grid;
    gap: 8px;
  }
  /* A header that holds only hidden words takes no row, so the value starts under the title. */
  .editor--sheet .editor__header:not(:has(> :not(.sr-only))) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .editor__title {
    margin-block-end: -8px;
  }
  /* The inspector column scrolls on its own, so the token's name stays at its top. */
  @media (min-width: 1200px) {
    .editor__title {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
      margin-block: -16px;
      padding-block: 16px 8px;
      background: var(--_theme-editor-surface);
    }
    /* A control reached with Tab stops below the name rather than under it. */
    .editor :global(:is(a[href], button, input, select, textarea)) {
      scroll-margin-block-start: 4rem;
    }
  }
  h2 {
    margin: 0;
    font-size: var(--cinder-text-lg);
    font-weight: var(--cinder-font-semibold);
  }
  p {
    margin: 0;
  }
  .muted {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .editor__start {
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-medium);
  }
  .editor__facts {
    display: grid;
    gap: 4px;
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .editor__facts > div {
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
    font-size: var(--cinder-text-xs);
  }
  @media (min-width: 768px) and (max-width: 1199.98px) and (max-height: 680px) {
    .editor {
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
      padding: 12px;
    }
    .editor__header {
      gap: 4px;
    }
    .editor__facts > div {
      grid-template-columns: auto minmax(0, 1fr);
    }
  }
  .editor__family {
    display: grid;
    gap: 12px;
    padding-block-start: 16px;
    border-block-start: 1px solid var(--cinder-border);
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
</style>
