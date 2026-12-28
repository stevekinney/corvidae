<script lang="ts" module>
  export type { ZoomPanViewerProps } from './zoom-pan-viewer.types.ts';
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import Plus from '@lucide/svelte/icons/plus';
  import Minus from '@lucide/svelte/icons/minus';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { ZoomPanViewerProps } from './zoom-pan-viewer.types.ts';
  import './zoom-pan-viewer.css';
  let {
    class: customClassName,
    children,
    scale = $bindable(1),
    fit = false,
    onTransformChange,
    ariaLabel = 'Zoomable viewer',
    onkeydown: consumerOnkeydown,
    onwheel: consumerOnwheel,
    onpointerdown: consumerOnpointerdown,
    onpointermove: consumerOnpointermove,
    onpointerup: consumerOnpointerup,
    onpointercancel: consumerOnpointercancel,
    ...rest
  }: ZoomPanViewerProps = $props();
  let x = $state(0);
  let y = $state(0);
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDistance = 0;
  const clampScale = (value: number) =>
    Number.isFinite(value) ? Math.min(8, Math.max(0.25, value)) : 1;
  const normalizedScale = $derived(clampScale(scale));
  function update(nextScale: number, nextX = x, nextY = y) {
    scale = clampScale(nextScale);
    x = nextX;
    y = nextY;
    onTransformChange?.({ scale, x, y });
  }
  let viewportElement: HTMLDivElement | undefined = $state();
  // True while the content is wider than the stage, so the stage fades its inline end: content cut
  // off at the edge with nothing to say so reads as a broken layout, not as something to pan to.
  let clipped = $state(false);
  // The transform the viewer rests at and Reset returns to: the content at its own size, or, with
  // `fit`, scaled down so a diagram wider than the stage starts whole.
  let home = { scale: 1, x: 0 };
  let fitted = false;
  function watchClipping(stage: HTMLDivElement) {
    const measure = () => {
      const content = stage.querySelector<HTMLElement>('.cinder-zoom-pan-viewer__viewport');
      clipped = content !== null && content.offsetWidth > stage.clientWidth + 1;
      if (fit && content !== null && content.offsetWidth > 0 && stage.clientWidth > 0) {
        const fitScale = clampScale(Math.min(1, stage.clientWidth / content.offsetWidth));
        home = { scale: fitScale, x: (-content.offsetWidth * (1 - fitScale)) / 2 };
        // Once, before the reader has touched the view: a later resize never undoes their zoom.
        if (!fitted) {
          fitted = true;
          if (scale === 1 && x === 0 && y === 0 && home.scale !== 1) {
            update(home.scale, home.x, 0);
          }
        }
        clipped = clipped && home.scale === 1;
      }
    };
    // Untracked: the first measure writes the view it reads, which would re-run this attachment.
    untrack(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    const content = stage.querySelector('.cinder-zoom-pan-viewer__viewport');
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }
  /**
   * A screen point as an offset from the content's transform origin, its untransformed centre. The
   * transform scales about that centre and then translates, so the rendered box's centre sits at
   * the origin plus the current translation; the origin is not the viewer's centre once the
   * controls bar sits above the content or the content is wider than the viewer.
   */
  function anchorAt(clientX: number, clientY: number) {
    if (!viewportElement) return { x: 0, y: 0 };
    const rect = viewportElement.getBoundingClientRect();
    return {
      x: clientX - (rect.left + rect.width / 2 - x),
      y: clientY - (rect.top + rect.height / 2 - y),
    };
  }
  function zoomAt(factor: number, anchor?: { x: number; y: number }) {
    const px = anchor?.x ?? 0;
    const py = anchor?.y ?? 0;
    const next = clampScale(normalizedScale * factor);
    const ratio = next / normalizedScale;
    update(next, px - (px - x) * ratio, py - (py - y) * ratio);
  }
  function keydown(event: KeyboardEvent & { currentTarget: HTMLDivElement }) {
    if (event.target !== event.currentTarget) {
      consumerOnkeydown?.(event);
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomAt(1.2);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomAt(1 / 1.2);
    } else if (event.key === '0') {
      event.preventDefault();
      update(home.scale, home.x, 0);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      panBy(-32, 0);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      panBy(32, 0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      panBy(0, -32);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      panBy(0, 32);
    }
    consumerOnkeydown?.(event);
  }
  function panBy(deltaX: number, deltaY: number) {
    update(normalizedScale, x + deltaX, y + deltaY);
  }
  function isInteractiveTarget(target: EventTarget | null): boolean {
    return (
      target instanceof Element &&
      !!target.closest(
        'summary, button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="link"]',
      )
    );
  }
  function dragstart(event: DragEvent & { currentTarget: HTMLDivElement }) {
    if (isInteractiveTarget(event.target)) return;
    event.preventDefault();
  }
  function pointerdown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (isInteractiveTarget(event.target)) {
      consumerOnpointerdown?.(event);
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) {
      dragging = true;
      startX = event.clientX;
      startY = event.clientY;
      originX = x;
      originY = y;
    } else if (pointers.size === 2) {
      const values = [...pointers.values()];
      const first = values[0];
      const second = values[1];
      if (first && second) pinchDistance = Math.hypot(first.x - second.x, first.y - second.y);
      dragging = false;
    }
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    consumerOnpointerdown?.(event);
  }
  function pointermove(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (!pointers.has(event.pointerId)) {
      consumerOnpointermove?.(event);
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2) {
      const values = [...pointers.values()];
      const first = values[0];
      const second = values[1];
      if (!first || !second) {
        consumerOnpointermove?.(event);
        return;
      }
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      if (pinchDistance) {
        zoomAt(
          distance / pinchDistance,
          anchorAt((first.x + second.x) / 2, (first.y + second.y) / 2),
        );
      }
      pinchDistance = distance;
    } else if (dragging)
      update(normalizedScale, originX + event.clientX - startX, originY + event.clientY - startY);
    consumerOnpointermove?.(event);
  }
  function cleanupPointer(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    pointers.delete(event.pointerId);
    pinchDistance = 0;
    const remaining = pointers.values().next().value as { x: number; y: number } | undefined;
    if (remaining) {
      dragging = true;
      startX = remaining.x;
      startY = remaining.y;
      originX = x;
      originY = y;
    } else {
      dragging = false;
    }
  }
  function pointerup(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    cleanupPointer(event);
    consumerOnpointerup?.(event);
  }
  function pointercancel(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    cleanupPointer(event);
    consumerOnpointercancel?.(event);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex: the region is keyboard-focusable for zoom and pan controls. -->
<div
  class={classNames('cinder-zoom-pan-viewer', customClassName)}
  role="region"
  aria-label={ariaLabel}
  tabindex="0"
  onkeydown={keydown}
  ondragstart={dragstart}
  onwheel={(event) => {
    if (event.deltaY === 0) {
      consumerOnwheel?.(event);
      return;
    }
    if (isInteractiveTarget(event.target)) {
      consumerOnwheel?.(event);
      return;
    }
    event.preventDefault();
    zoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, anchorAt(event.clientX, event.clientY));
    consumerOnwheel?.(event);
  }}
  onpointerdown={pointerdown}
  onpointermove={pointermove}
  onpointerup={pointerup}
  onpointercancel={pointercancel}
  {...rest}
>
  <!-- The controls are a bar of their own above the stage, never laid over the content: the stage
       clips the zoomed content, so a panned or zoomed diagram cannot slide under a button. -->
  <div class="cinder-zoom-pan-viewer__controls" role="group" aria-label="Zoom controls">
    <Button variant="secondary" iconOnly aria-label="Zoom in" onclick={() => zoomAt(1.2)}
      ><Plus /></Button
    ><Button
      variant="secondary"
      iconOnly
      aria-label="Reset zoom"
      onclick={() => update(home.scale, home.x, 0)}><RotateCcw /></Button
    ><Button variant="secondary" iconOnly aria-label="Zoom out" onclick={() => zoomAt(1 / 1.2)}
      ><Minus /></Button
    >
  </div>
  <div
    class="cinder-zoom-pan-viewer__stage"
    data-cinder-clipped={clipped || undefined}
    {@attach watchClipping}
  >
    <div
      bind:this={viewportElement}
      class="cinder-zoom-pan-viewer__viewport"
      style={`transform: translate(${x}px, ${y}px) scale(${normalizedScale})`}
    >
      {@render children()}
    </div>
  </div>
</div>
