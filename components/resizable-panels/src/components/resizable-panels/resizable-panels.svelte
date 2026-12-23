<script lang="ts" module>
  export type {
    ResizablePanelDefinition,
    ResizablePanelRenderContext,
    ResizablePanelSize,
    ResizablePanelSizeState,
    ResizablePanelsCollapseTarget,
    ResizablePanelsOrientation,
    ResizablePanelsProps,
    ResizablePanelsResizeEvent,
    ResizablePanelsResizeReason,
  } from './resizable-panels.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import {
    applyPointerDragDelta,
    applyPairDelta,
    applyPairSnap,
    createInitialLayoutState,
    getHandleAriaState,
    hasLayoutPixelChanges,
    getLayoutSnapshot,
    getPaneDefaultSizeSignature,
    getPaneLayoutSignature,
    rebaseLayoutState,
    resolveKeyboardStep,
    setLeadingPanePixels,
    toggleCollapseForHandle,
    validatePanes,
  } from './resizable-panels-sizing.ts';
  import type {
    ResizablePanelRenderContext,
    ResizablePanelSize,
    ResizablePanelsProps,
    ResizablePanelsResizeEvent,
    ResizablePanelsResizeReason,
  } from './resizable-panels.types.ts';
  import type { ResizablePanelsLayoutState } from './resizable-panels-sizing.ts';
  import { useResizeObserver } from '@lostgradient/foundation/utilities/use-resize-observer.svelte.ts';
  import './resizable-panels.css';

  let {
    panes,
    orientation = 'horizontal',
    keyboardStep,
    snapThreshold = { value: 8, unit: 'px' },
    collapseOnDoubleClick = false,
    collapseTarget = 'nearest-collapsible',
    onLayoutChange,
    onLayoutCommit,
    children,
    class: className,
    ...rest
  }: ResizablePanelsProps = $props();

  const componentId = $props.id();
  let rootElement: HTMLDivElement | undefined = $state();
  let measuredRootPixels = $state(0);
  let measuredHandlePixels = $state(8);
  let activeHandleIndex = $state<number | null>(null);
  let activePointerId = $state<number | null>(null);
  let activeHandleElement = $state<HTMLElement | null>(null);
  let previousPointerAxis = $state(0);
  let pointerDragChanged = $state(false);
  let layoutState: ResizablePanelsLayoutState | null = $state(null);
  let previousPaneLayoutSignature = $state('');
  let previousPaneDefaultSizeSignature = $state('');

  const issues = $derived(validatePanes(panes));

  function computeAvailablePanePixels(
    rootPixels = measuredRootPixels,
    handlePixels = measuredHandlePixels,
  ): number {
    return Math.max(0, rootPixels - Math.max(0, panes.length - 1) * handlePixels);
  }

  const availablePanePixels = $derived(computeAvailablePanePixels());

  const unmeasuredSizes = $derived(
    panes.map((pane, index) => {
      const percent = panes.length > 0 ? 100 / panes.length : 0;
      const size: ResizablePanelSize = { value: percent, unit: 'percent' };
      const context: ResizablePanelRenderContext = {
        id: pane.id,
        index,
        collapsed: Boolean(pane.defaultCollapsed && pane.collapsible),
        size,
        pixelSize: 0,
        percentage: percent,
      };
      return context;
    }),
  );

  function emit(reason: ResizablePanelsResizeReason, committed: boolean): void {
    if (!layoutState) return;
    const detail: ResizablePanelsResizeEvent = {
      reason,
      orientation,
      sizes: getLayoutSnapshot(layoutState, panes),
    };
    onLayoutChange?.(detail);
    if (committed) {
      onLayoutCommit?.(detail);
    }
  }

  function syncMeasuredLayout(nextAvailablePanePixels = availablePanePixels): void {
    if (panes.length === 0) {
      layoutState = null;
      previousPaneLayoutSignature = '';
      previousPaneDefaultSizeSignature = '';
      return;
    }
    const normalizedAvailablePanePixels = Math.max(0, nextAvailablePanePixels);
    const nextPaneLayoutSignature = getPaneLayoutSignature(panes);
    const nextPaneDefaultSizeSignature = getPaneDefaultSizeSignature(panes);
    if (!layoutState) {
      layoutState = createInitialLayoutState(panes, normalizedAvailablePanePixels, orientation);
      previousPaneLayoutSignature = nextPaneLayoutSignature;
      previousPaneDefaultSizeSignature = nextPaneDefaultSizeSignature;
      return;
    }
    if (
      layoutState.availablePanePixels !== normalizedAvailablePanePixels ||
      layoutState.orientation !== orientation
    ) {
      const previousAvailablePanePixels = layoutState.availablePanePixels;
      layoutState = rebaseLayoutState(
        layoutState,
        panes,
        normalizedAvailablePanePixels,
        orientation,
      );
      previousPaneLayoutSignature = nextPaneLayoutSignature;
      previousPaneDefaultSizeSignature = nextPaneDefaultSizeSignature;
      if (previousAvailablePanePixels > 0 && normalizedAvailablePanePixels > 0) {
        emit('rebase', true);
      }
      return;
    }
    if (
      layoutState.panels.length !== panes.length ||
      layoutState.panels.some((panel, index) => panel.id !== panes[index]?.id) ||
      previousPaneLayoutSignature !== nextPaneLayoutSignature
    ) {
      const previousLayoutState = layoutState;
      const nextLayoutState = rebaseLayoutState(
        layoutState,
        panes,
        normalizedAvailablePanePixels,
        orientation,
        { useDefaultSizes: previousPaneDefaultSizeSignature !== nextPaneDefaultSizeSignature },
      );
      layoutState = nextLayoutState;
      previousPaneLayoutSignature = nextPaneLayoutSignature;
      previousPaneDefaultSizeSignature = nextPaneDefaultSizeSignature;
      if (hasLayoutPixelChanges(previousLayoutState, nextLayoutState)) {
        emit('rebase', true);
      }
    }
  }

  function measureRoot(element: HTMLElement | undefined = rootElement): void {
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const rootPixels = orientation === 'horizontal' ? rect.width : rect.height;
    const firstHandle = element.querySelector<HTMLElement>('.cinder-resizable-panels__handle');
    let handlePixels = measuredHandlePixels;
    if (firstHandle) {
      const handleRect = firstHandle.getBoundingClientRect();
      handlePixels = orientation === 'horizontal' ? handleRect.width : handleRect.height;
    }
    measuredRootPixels = rootPixels;
    measuredHandlePixels = handlePixels;
    syncMeasuredLayout(computeAvailablePanePixels(rootPixels, handlePixels));
  }

  const resizeAttachment = useResizeObserver(() => {
    measureRoot();
  });

  $effect(() => {
    void orientation;
    void panes;
    if (rootElement) {
      measureRoot();
      return;
    }
    syncMeasuredLayout();
  });

  $effect(() => {
    if (!issues.length) return;
    for (const issue of issues) {
      devWarn(`[cinder/ResizablePanels] ${issue}`);
    }
  });

  function axisValueFromPointerEvent(event: PointerEvent): number {
    return orientation === 'horizontal' ? event.clientX : event.clientY;
  }

  function handlePointerDown(event: PointerEvent, handleIndex: number): void {
    if (event.button !== 0) return;
    if (!layoutState) return;
    if (activePointerId !== null) return;
    activeHandleIndex = handleIndex;
    activePointerId = event.pointerId;
    previousPointerAxis = axisValueFromPointerEvent(event);
    pointerDragChanged = false;
    if (event.currentTarget instanceof HTMLElement) {
      activeHandleElement = event.currentTarget;
      event.currentTarget.focus();
      if ('setPointerCapture' in event.currentTarget) {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    }
  }

  function handlePointerMove(event: PointerEvent): void {
    if (activeHandleIndex === null || activePointerId !== event.pointerId || !layoutState) return;
    const next = applyPointerDragDelta(
      layoutState,
      panes,
      activeHandleIndex,
      previousPointerAxis,
      axisValueFromPointerEvent(event),
      snapThreshold,
    );
    previousPointerAxis = next.axis;
    if (!next.changed) return;
    layoutState = next.state;
    pointerDragChanged = true;
    emit('pointer', false);
  }

  function endPointerDrag(event: PointerEvent): void {
    if (activeHandleIndex === null || activePointerId !== event.pointerId) return;
    if (activeHandleElement && 'releasePointerCapture' in activeHandleElement) {
      try {
        activeHandleElement.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore capture release failures in incomplete DOM implementations.
      }
    }
    activeHandleIndex = null;
    activePointerId = null;
    activeHandleElement = null;
    if (pointerDragChanged) {
      emit('pointer', true);
    }
    pointerDragChanged = false;
  }

  function toggleCollapse(handleIndex: number, reason: ResizablePanelsResizeReason): boolean {
    if (!collapseOnDoubleClick || !layoutState) return false;
    const result = toggleCollapseForHandle(layoutState, panes, handleIndex, collapseTarget);
    if (!result.changed) return false;
    layoutState = result.state;
    emit(reason, true);
    return true;
  }

  function handleDoubleClick(handleIndex: number): void {
    toggleCollapse(handleIndex, 'double-click');
  }

  function handleKeyDown(event: KeyboardEvent, handleIndex: number): void {
    if (!layoutState) return;
    const separatorOrientation = orientation === 'horizontal' ? 'vertical' : 'horizontal';
    const step = resolveKeyboardStep(keyboardStep, availablePanePixels, event.shiftKey ? 10 : 1);
    let nextState: ResizablePanelsLayoutState | null = null;

    if (separatorOrientation === 'vertical') {
      if (event.key === 'ArrowLeft')
        nextState = applyPairDelta(layoutState, panes, handleIndex, -step);
      if (event.key === 'ArrowRight')
        nextState = applyPairDelta(layoutState, panes, handleIndex, step);
    } else {
      if (event.key === 'ArrowUp')
        nextState = applyPairDelta(layoutState, panes, handleIndex, -step);
      if (event.key === 'ArrowDown')
        nextState = applyPairDelta(layoutState, panes, handleIndex, step);
    }

    // Enter is the keyboard route to what a double-click does, as in the ARIA window splitter
    // pattern: without it a collapsible pane could only be collapsed with a pointer.
    if (event.key === 'Enter' && collapseOnDoubleClick) {
      if (toggleCollapse(handleIndex, 'keyboard')) event.preventDefault();
      return;
    }

    if (event.key === 'Home') {
      nextState = setLeadingPanePixels(layoutState, panes, handleIndex, 0, {
        allowCollapsedLeadingMinimum: layoutState.panels[handleIndex]!.collapsed,
        allowCollapsedTrailingMinimum: layoutState.panels[handleIndex + 1]!.collapsed,
      });
    }

    if (event.key === 'End') {
      const pairTotal =
        layoutState.panels[handleIndex]!.sizePixels +
        layoutState.panels[handleIndex + 1]!.sizePixels;
      nextState = setLeadingPanePixels(layoutState, panes, handleIndex, pairTotal, {
        allowCollapsedLeadingMinimum: layoutState.panels[handleIndex]!.collapsed,
        allowCollapsedTrailingMinimum: layoutState.panels[handleIndex + 1]!.collapsed,
      });
    }

    if (!nextState) return;
    event.preventDefault();
    const snappedState = applyPairSnap(nextState, panes, handleIndex, snapThreshold);
    if (!hasLayoutPixelChanges(layoutState, snappedState)) return;
    layoutState = snappedState;
    emit('keyboard', true);
  }

  function paneContext(index: number): ResizablePanelRenderContext {
    if (!layoutState) {
      return unmeasuredSizes[index]!;
    }
    const runtime = layoutState.panels[index]!;
    if (layoutState.availablePanePixels <= 0) {
      const unmeasured = unmeasuredSizes[index]!;
      return {
        ...unmeasured,
        id: runtime.id,
        index,
        collapsed: runtime.collapsed,
        size: runtime.collapsed ? { value: 0, unit: 'px' } : unmeasured.size,
        pixelSize: 0,
        percentage: runtime.collapsed ? 0 : unmeasured.percentage,
      };
    }
    const percentage =
      layoutState.availablePanePixels > 0
        ? (runtime.sizePixels / layoutState.availablePanePixels) * 100
        : 0;
    return {
      id: runtime.id,
      index,
      collapsed: runtime.collapsed,
      size:
        runtime.preferredUnit === 'px'
          ? { value: runtime.sizePixels, unit: 'px' }
          : { value: percentage, unit: 'percent' },
      pixelSize: runtime.sizePixels,
      percentage,
    };
  }

  function panelStyle(index: number): string | undefined {
    if (!layoutState) return undefined;
    if (layoutState.availablePanePixels <= 0) {
      return layoutState.panels[index]!.collapsed
        ? '--_cinder-resizable-panel-size:0px;'
        : undefined;
    }
    return `--_cinder-resizable-panel-size:${layoutState.panels[index]!.sizePixels}px;`;
  }

  function isPaneHiddenFromInteraction(context: ResizablePanelRenderContext): boolean {
    // Read the reactive `layoutState` ONCE into a local before branching, then
    // guard the local with an explicit early-return. During the unmeasured SSR
    // pass `layoutState` is null (the measuring effect has not run server-side),
    // and this function is called from the template — so a single, narrowed read
    // is the SSR-safe shape: there is no second read of a possibly-changed value,
    // and `currentLayoutState.availablePanePixels` is only reached once the local
    // is proven non-null. Preserves the original semantics exactly (null ⇒ not
    // hidden ⇒ `false`).
    const currentLayoutState = layoutState;
    if (currentLayoutState === null) return false;
    return (
      context.collapsed || (currentLayoutState.availablePanePixels > 0 && context.pixelSize <= 0)
    );
  }

  function handleAriaLabel(handleIndex: number): string {
    const name = `Resize ${panes[handleIndex]!.label} and ${panes[handleIndex + 1]!.label}`;
    // A collapsed pane leaves only its handle, so the handle says which pane is folded away.
    const collapsedLabels = [handleIndex, handleIndex + 1]
      .filter((paneIndex) => paneContext(paneIndex).collapsed)
      .map((paneIndex) => panes[paneIndex]!.label);
    return collapsedLabels.length > 0
      ? `${name} (${collapsedLabels.join(' and ')} collapsed)`
      : name;
  }

  /** Which side of a handle holds a collapsed pane, so the grip can point at it. */
  function collapsedSide(handleIndex: number): 'leading' | 'trailing' | undefined {
    if (paneContext(handleIndex).collapsed) return 'leading';
    if (paneContext(handleIndex + 1).collapsed) return 'trailing';
    return undefined;
  }

  function handleAriaOrientation(): 'horizontal' | 'vertical' {
    return orientation === 'horizontal' ? 'vertical' : 'horizontal';
  }

  function getUnmeasuredHandleAriaState(handleIndex: number): {
    valueNow: number;
    valueMin: number;
    valueMax: number;
    valueText: string;
  } {
    const leadingPercentage = unmeasuredSizes[handleIndex]?.percentage ?? 0;
    const trailingPercentage = unmeasuredSizes[handleIndex + 1]?.percentage ?? 0;
    const pairTotal = leadingPercentage + trailingPercentage;
    const valueNow = pairTotal > 0 ? Math.round((leadingPercentage / pairTotal) * 100) : 0;
    return {
      valueNow,
      valueMin: 0,
      valueMax: 100,
      // Match the measured-state format (`getHandleAriaState`): pixels first,
      // percent in parens. Pre-measurement the pixel span is unknown, so it
      // reports 0px. Keeping a single field order means a screen reader tracking
      // a focused handle does not hear the format invert on first paint.
      valueText: `0px (${valueNow}%)`,
    };
  }
</script>

<svelte:document
  onpointermove={activeHandleIndex !== null ? handlePointerMove : null}
  onpointerup={activeHandleIndex !== null ? endPointerDrag : null}
  onpointercancel={activeHandleIndex !== null ? endPointerDrag : null}
/>

<div
  {...rest}
  bind:this={rootElement}
  {@attach resizeAttachment}
  class={classNames('cinder-resizable-panels', className)}
  data-cinder-orientation={orientation}
>
  {#each panes as pane, index (pane.id)}
    {const context = $derived(paneContext(index))}
    {const hiddenFromInteraction = $derived(isPaneHiddenFromInteraction(context))}
    <section
      id={`${componentId}-${pane.id}`}
      class="cinder-resizable-panels__pane"
      data-cinder-collapsed={context.collapsed || undefined}
      aria-hidden={hiddenFromInteraction ? 'true' : undefined}
      inert={hiddenFromInteraction || undefined}
      style={panelStyle(index)}
    >
      {@render children(pane, context)}
    </section>

    {#if index < panes.length - 1}
      {const ariaState = $derived(
        layoutState && availablePanePixels > 0
          ? getHandleAriaState(layoutState, panes, index)
          : getUnmeasuredHandleAriaState(index),
      )}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <span
        class="cinder-resizable-panels__handle"
        data-cinder-orientation={orientation}
        data-cinder-collapsed-side={collapsedSide(index)}
        role="separator"
        tabindex="0"
        aria-controls={`${componentId}-${panes[index]!.id} ${componentId}-${panes[index + 1]!.id}`}
        aria-label={handleAriaLabel(index)}
        aria-orientation={handleAriaOrientation()}
        aria-valuemin={ariaState.valueMin}
        aria-valuemax={ariaState.valueMax}
        aria-valuenow={ariaState.valueNow}
        aria-valuetext={ariaState.valueText}
        onpointerdown={(event) => handlePointerDown(event, index)}
        onkeydown={(event) => handleKeyDown(event, index)}
        ondblclick={() => handleDoubleClick(index)}
      >
        <span aria-hidden="true" class="cinder-resizable-panels__handle-line"></span>
      </span>
    {/if}
  {/each}
</div>
