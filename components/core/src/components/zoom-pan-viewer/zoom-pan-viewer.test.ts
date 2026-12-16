/// <reference lib="dom" />
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
setupHappyDom();
const { createEvent, fireEvent, render } = await import('@testing-library/svelte');
const { default: ZoomPanViewer } = await import('./zoom-pan-viewer.svelte');
const { createRawSnippet } = await import('svelte');
const textSnippet = (text: string) =>
  createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));
describe('ZoomPanViewer', () => {
  test('standalone sidecar imports Button styles', () => {
    const css = readFileSync(new URL('./zoom-pan-viewer.css', import.meta.url), 'utf8');
    expect(
      css.startsWith(
        '@layer cinder.tokens, cinder.foundation, cinder.components, cinder.utilities;',
      ),
    ).toBe(true);
    expect(css).toContain("@import '../button/button.css';");
  });

  test('renders content and named controls', () => {
    const { container } = render(ZoomPanViewer, { children: textSnippet('diagram') });
    expect(container.textContent).toContain('diagram');
    expect(container.querySelector('[aria-label="Zoom in"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Reset zoom"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Zoom out"]')).not.toBeNull();
  });

  test('uses region semantics, clamps external scale, and pans with arrow keys', async () => {
    const onTransformChange = () => {};
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('diagram'),
      scale: 100,
      onTransformChange,
    });
    const viewer = requiredInstance(container.querySelector('[role="region"]'), HTMLElement);
    expect(viewer).not.toBeNull();
    expect(
      container.querySelector('.cinder-zoom-pan-viewer__viewport')?.getAttribute('style'),
    ).toContain('scale(8)');
    await fireEvent.keyDown(viewer, { key: 'ArrowRight' });
    expect(
      container.querySelector('.cinder-zoom-pan-viewer__viewport')?.getAttribute('style'),
    ).toContain('translate(32px');
  });

  test('normalizes a non-finite external scale before rendering', () => {
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('diagram'),
      scale: Number.NaN,
    });
    expect(
      container.querySelector('.cinder-zoom-pan-viewer__viewport')?.getAttribute('style'),
    ).toContain('scale(1)');
  });

  test('does not consume wheel gestures from interactive descendants', async () => {
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('<button type="button">Interactive</button>'),
    });
    const button = container.querySelector('button')!;
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 });
    button.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
    expect(
      container.querySelector('.cinder-zoom-pan-viewer__viewport')?.getAttribute('style'),
    ).toContain('scale(1)');
  });

  test('ignores horizontal-only wheel gestures', async () => {
    const { container } = render(ZoomPanViewer, { children: textSnippet('diagram') });
    const wheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaX: 100,
      deltaY: 0,
    });
    container.querySelector('[role="region"]')!.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
  });

  test('preserves consumer event handlers while handling keyboard controls', async () => {
    let received = false;
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('diagram'),
      onkeydown: () => (received = true),
    });
    await fireEvent.keyDown(container.querySelector('[role="region"]')!, { key: '+' });
    expect(received).toBe(true);
  });

  test('ignores keyboard shortcuts bubbled from interactive descendants', async () => {
    const { container } = render(ZoomPanViewer, { children: textSnippet('diagram') });
    const viewer = container.querySelector('[role="region"]')!;
    const zoomIn = container.querySelector('[aria-label="Zoom in"]')!;
    const viewport = container.querySelector('.cinder-zoom-pan-viewer__viewport')!;

    await fireEvent.keyDown(zoomIn, { key: '+' });
    expect(viewport.getAttribute('style')).toContain('scale(1)');

    await fireEvent.keyDown(viewer, { key: '+' });
    expect(viewport.getAttribute('style')).toContain('scale(1.2)');
  });

  test('does not capture pointer gestures from interactive descendants', async () => {
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('<button type="button">Interactive</button>'),
    });
    const button = container.querySelector('button')!;
    await fireEvent.pointerDown(button, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(
      container.querySelector('.cinder-zoom-pan-viewer__viewport')?.getAttribute('style'),
    ).toContain('translate(0px');
  });

  test('prevents native dragging for noninteractive pan content', () => {
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('<img src="diagram.png" alt="Diagram" />'),
    });
    const image = container.querySelector('img')!;
    const dragEvent = createEvent.dragStart(image);

    fireEvent(image, dragEvent);

    expect(dragEvent.defaultPrevented).toBe(true);
  });

  test('allows native touch behavior for interactive descendants', () => {
    const css = readFileSync(new URL('./zoom-pan-viewer.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-zoom-pan-viewer\s+:where\([\s\S]*button,[\s\S]*touch-action:\s*auto;/,
    );
    expect(css).toContain("[contenteditable='true']");
  });

  test('cleans up cancelled pointers without dispatching pointerup', async () => {
    let pointerupCount = 0;
    let pointercancelCount = 0;
    const { container } = render(ZoomPanViewer, {
      children: textSnippet('diagram'),
      onpointerup: () => (pointerupCount += 1),
      onpointercancel: () => (pointercancelCount += 1),
    });
    const viewer = container.querySelector('[role="region"]')!;
    const viewport = container.querySelector('.cinder-zoom-pan-viewer__viewport')!;

    await fireEvent.pointerDown(viewer, { pointerId: 1, clientX: 10, clientY: 10 });
    await fireEvent.pointerCancel(viewer, { pointerId: 1, clientX: 10, clientY: 10 });
    await fireEvent.pointerMove(viewer, { pointerId: 1, clientX: 40, clientY: 40 });

    expect(pointerupCount).toBe(0);
    expect(pointercancelCount).toBe(1);
    expect(viewport.getAttribute('style')).toContain('translate(0px, 0px)');
  });

  test('anchors pinch zoom at the gesture midpoint', async () => {
    const { container } = render(ZoomPanViewer, { children: textSnippet('diagram') });
    const viewer = requiredInstance(container.querySelector('[role="region"]'), HTMLDivElement);
    const viewport = requiredInstance(
      container.querySelector('.cinder-zoom-pan-viewer__viewport'),
      HTMLElement,
    );
    viewer.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    });

    await fireEvent.pointerDown(viewer, { pointerId: 1, clientX: 10, clientY: 10 });
    await fireEvent.pointerDown(viewer, { pointerId: 2, clientX: 30, clientY: 30 });
    await fireEvent.pointerMove(viewer, { pointerId: 1, clientX: 5, clientY: 5 });
    await fireEvent.pointerMove(viewer, { pointerId: 2, clientX: 35, clientY: 35 });

    expect(viewport.getAttribute('style')).not.toContain('translate(0px, 0px)');
    expect(viewport.getAttribute('style')).toContain('scale(1.5)');
  });

  test('resumes one-pointer panning after a pinch pointer is released', async () => {
    const { container } = render(ZoomPanViewer, { children: textSnippet('diagram') });
    const viewer = requiredInstance(container.querySelector('[role="region"]'), HTMLDivElement);
    const viewport = container.querySelector('.cinder-zoom-pan-viewer__viewport')!;
    await fireEvent.pointerDown(viewer, { pointerId: 1, clientX: 10, clientY: 10 });
    await fireEvent.pointerDown(viewer, { pointerId: 2, clientX: 30, clientY: 30 });
    await fireEvent.pointerUp(viewer, { pointerId: 2, clientX: 30, clientY: 30 });
    await fireEvent.pointerMove(viewer, { pointerId: 1, clientX: 40, clientY: 10 });
    expect(viewport.getAttribute('style')).toContain('translate(30px, 0px)');
  });
});

describe('ZoomPanViewer bounds', () => {
  test('draws its own edge and corners so it is visible on a page of the same colour', () => {
    const css = readFileSync(new URL('./zoom-pan-viewer.css', import.meta.url), 'utf8');
    const rule = css.slice(css.indexOf('.cinder-zoom-pan-viewer {'), css.indexOf('}'));
    expect(rule).toContain('border: var(--cinder-border-width) solid var(--cinder-border-control)');
    expect(rule).toContain('border-radius: var(--cinder-radius-surface)');
  });
});

describe('ZoomPanViewer controls and rendering', () => {
  const css = readFileSync(new URL('./zoom-pan-viewer.css', import.meta.url), 'utf8');

  test('the controls are a bar above the stage, not an overlay on the content', () => {
    const { container } = render(ZoomPanViewer, {
      ariaLabel: 'Diagram',
      children: createRawSnippet(() => ({ render: () => '<p>Content</p>' })),
    });
    const root = container.querySelector('.cinder-zoom-pan-viewer')!;
    const bar = root.querySelector(':scope > .cinder-zoom-pan-viewer__controls');
    const stage = root.querySelector(':scope > .cinder-zoom-pan-viewer__stage');
    expect(bar).not.toBeNull();
    expect(stage?.querySelector('.cinder-zoom-pan-viewer__viewport')).not.toBeNull();
    // Document order is visual order: the bar comes first, so a keyboard reaches it first.
    expect(bar!.compareDocumentPosition(stage!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(css).not.toMatch(/__controls \{[^}]*position: absolute/);
  });

  test('the zoomed content is not promoted to a fixed-scale layer', () => {
    expect(css).not.toContain('will-change');
  });
});
