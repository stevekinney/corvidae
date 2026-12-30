/// <reference lib="dom" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { compileModule } from 'svelte/compiler';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import {
  applyAnchoredOverlayMaxBlockSize,
  getAnchoredOverlayAvailableHeightStyle,
  getAnchoredOverlayCollisionOptions,
  getAnchoredOverlayMaxBlockSizeStyle,
  getAnchoredOverlayWidthStyle,
  isAnchoredOverlayWriteCurrent,
} from './anchored-overlay.svelte.ts';

setupHappyDom();

class BoundaryResizeObserver implements ResizeObserver {
  static instances: BoundaryResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  observed: Element[] = [];

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    BoundaryResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  unobserve(target: Element): void {
    this.observed = this.observed.filter((element) => element !== target);
  }

  disconnect(): void {
    this.observed = [];
  }

  trigger(target: Element): void {
    this.callback([{ target } as ResizeObserverEntry], this);
  }
}

const computePositionSpy = mock(async (anchor: Element, panel: HTMLElement, options: unknown) => {
  const middleware = ((options as { middleware?: unknown[] }).middleware ?? []) as Array<{
    name?: string;
    options?: {
      apply?: (state: {
        availableHeight: number;
        elements: { floating: HTMLElement; reference: Element };
      }) => void;
      boundary?: Element;
    };
  }>;
  const sizeMiddleware = middleware.find((entry) => entry.name === 'size');
  const boundary = sizeMiddleware?.options?.boundary;
  const availableHeight = boundary?.getBoundingClientRect().height ?? 0;
  sizeMiddleware?.options?.apply?.({
    availableHeight,
    elements: { floating: panel, reference: anchor },
  });
  // Simulate Floating UI's arrow middleware having resolved a cross-axis
  // offset — real `arrow()` populates `middlewareData.arrow` internally;
  // this mock stands in for that resolution when an `arrow` middleware entry
  // is present in the request.
  const arrowRequested = middleware.some((entry) => entry.name === 'arrow');
  return {
    x: 12,
    y: 18,
    placement: 'bottom-start',
    middlewareData: arrowRequested ? { arrow: { x: 6 } } : {},
  };
});
const autoUpdateTeardown = mock(() => {});
const autoUpdateSpy = mock(
  (_anchor: Element, _panel: HTMLElement, update: () => void | Promise<void>) => {
    void update();
    return autoUpdateTeardown;
  },
);

mock.module('@floating-ui/dom', () => ({
  arrow: () => ({ name: 'arrow', fn: () => ({}) }),
  autoUpdate: autoUpdateSpy,
  computePosition: computePositionSpy,
  flip: (options: unknown) => ({ name: 'flip', options, fn: () => ({}) }),
  offset: (options: unknown) => ({ name: 'offset', options, fn: () => ({}) }),
  shift: (options: unknown) => ({ name: 'shift', options, fn: () => ({}) }),
  limitShift: (options: unknown) => ({ options }),
  size: (options: unknown) => ({ name: 'size', options, fn: () => ({}) }),
}));

const { cleanup, render, screen, waitFor } = await import('@testing-library/svelte');
const { settled } = await import('svelte');
const { default: AnchoredOverlayBoundaryFixture } =
  await import('../test/fixtures/anchored-overlay-boundary-fixture.svelte');

const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: BoundaryResizeObserver,
    writable: true,
  });
});

beforeEach(() => {
  BoundaryResizeObserver.instances = [];
  computePositionSpy.mockClear();
  autoUpdateTeardown.mockClear();
  autoUpdateSpy.mockClear();
});

afterEach(() => {
  cleanup();
});

afterAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: originalResizeObserver,
    writable: true,
  });
});

describe('anchored overlay width styles', () => {
  test('match-anchor locks the floating surface to the anchor width', () => {
    expect(getAnchoredOverlayWidthStyle('match-anchor', { width: 144 })).toBe(
      'min-inline-size: 144px; inline-size: 144px;',
    );
  });

  test('match-anchor omits width when the anchor has no measurable width', () => {
    expect(getAnchoredOverlayWidthStyle('match-anchor', { width: 0 })).toBe('');
  });

  test('menu uses compact intrinsic sizing bounded by the viewport', () => {
    const style = getAnchoredOverlayWidthStyle('menu', { width: 320 });
    expect(style).toContain('inline-size: max-content');
    expect(style).toContain('min-inline-size: min(12rem');
    expect(style).toContain('max-inline-size: min(24rem');
  });

  test('content keeps a bounded max width without forcing intrinsic menu sizing', () => {
    expect(getAnchoredOverlayWidthStyle('content', { width: 320 })).toBe(
      'max-inline-size: min(28rem, calc(100vw - var(--cinder-space-4)));',
    );
  });

  test('none leaves width entirely to the component stylesheet', () => {
    expect(getAnchoredOverlayWidthStyle('none', { width: 320 })).toBe('');
  });

  test('available height style clamps negative space and preserves measured space', () => {
    expect(getAnchoredOverlayAvailableHeightStyle(320)).toBe('320px');
    expect(getAnchoredOverlayAvailableHeightStyle(-1)).toBe('0px');
  });

  test('applies the available-height cap during measurement and supports cleanup', () => {
    const panel = {
      style: {
        maxBlockSize: '',
        removeProperty(property: string) {
          if (property === 'max-block-size') this.maxBlockSize = '';
        },
      },
    } as unknown as HTMLElement;

    expect(getAnchoredOverlayMaxBlockSizeStyle(320, '24rem')).toBe('min(24rem, 320px)');
    expect(applyAnchoredOverlayMaxBlockSize(panel, 320, '24rem')).toBe('min(24rem, 320px)');
    expect(panel.style.maxBlockSize).toBe('min(24rem, 320px)');

    panel.style.removeProperty('max-block-size');
    expect(panel.style.maxBlockSize).toBe('');
  });

  test('rejects stale or cancelled positioning sessions before DOM writes', () => {
    expect(isAnchoredOverlayWriteCurrent(3, 3, false)).toBe(true);
    expect(isAnchoredOverlayWriteCurrent(2, 3, false)).toBe(false);
    expect(isAnchoredOverlayWriteCurrent(3, 3, true)).toBe(false);
  });

  test('server compilation omits Floating UI runtime imports', async () => {
    const sourcePath = `${import.meta.dir}/anchored-overlay.svelte.ts`;
    const source = await Bun.file(sourcePath).text();
    expect(source).toContain('sizeMiddleware({');
    expect(source).toContain('getAnchoredOverlayCollisionOptions(boundary, shiftPadding)');
    const moduleSource = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
    const result = compileModule(moduleSource, {
      filename: sourcePath,
      generate: 'server',
      dev: false,
    });

    expect(result.js.code).not.toContain('@floating-ui/dom');
  });

  test('recomputes available-height sizing when an explicit boundary changes only height', async () => {
    let boundaryHeight = 240;
    render(AnchoredOverlayBoundaryFixture);
    const boundary = screen.getByTestId('boundary');
    const panel = screen.getByTestId('panel');
    boundary.getBoundingClientRect = () =>
      ({
        width: 360,
        height: boundaryHeight,
      }) as DOMRect;

    await waitFor(() => {
      expect(computePositionSpy).toHaveBeenCalledTimes(1);
    });

    const boundaryObserver = BoundaryResizeObserver.instances.find((observer) =>
      observer.observed.includes(boundary),
    );
    expect(boundaryObserver).toBeDefined();

    boundaryHeight = 120;
    boundaryObserver?.trigger(boundary);

    await waitFor(() => {
      expect(computePositionSpy).toHaveBeenCalledTimes(2);
    });
    // The second position is written a turn after it is measured.
    await waitFor(() => {
      expect(panel.getAttribute('style')).toContain('max-block-size: min(24rem, 120px)');
    });
  });

  test('clears available-height sizing when size turns off while open', async () => {
    const view = render(AnchoredOverlayBoundaryFixture, { size: true });
    const boundary = screen.getByTestId('boundary');
    const panel = screen.getByTestId('panel');
    boundary.getBoundingClientRect = () =>
      ({
        width: 360,
        height: 180,
      }) as DOMRect;

    await waitFor(() => {
      expect(panel.getAttribute('style')).toContain('max-block-size: min(24rem, 180px)');
    });

    await view.rerender({ size: false });

    await waitFor(() => {
      expect(computePositionSpy).toHaveBeenCalledTimes(2);
    });
    expect(panel.getAttribute('style')).not.toContain('max-block-size');
    expect(panel.style.maxBlockSize).toBe('');

    const boundaryObserver = BoundaryResizeObserver.instances.find((observer) =>
      observer.observed.includes(boundary),
    );
    boundaryObserver?.trigger(boundary);

    await waitFor(() => {
      expect(computePositionSpy).toHaveBeenCalledTimes(3);
    });
    expect(panel.getAttribute('style')).not.toContain('max-block-size');
    expect(panel.style.maxBlockSize).toBe('');
  });

  test('arrow style carries only the cross-axis offset, never a hardcoded static-side inset', async () => {
    render(AnchoredOverlayBoundaryFixture, { arrowVisible: true });
    const arrow = screen.getByTestId('arrow');

    await waitFor(() => {
      // The mock's `computePosition` resolves `middlewareData.arrow = { x: 6 }`
      // for a `bottom-start` placement — `x` is the Floating UI-computed
      // cross-axis offset, so only `left` should be written inline.
      expect(arrow.getAttribute('style')).toContain('left: 6px');
    });
    // Regression guard for the misplaced-caret defect: the static-side offset
    // (the side touching the panel — `top` for a bottom placement, `bottom`
    // for top, etc.) used to be hardcoded here as `-4px`, which beat every
    // consumer's own per-placement CSS on specificity and detached the arrow
    // from the panel edge in Popover and misshaped it in HoverCard. That
    // value must never reappear in the shared mechanism — each consumer's
    // own `[data-cinder-placement^='...']` CSS owns it instead.
    const style = arrow.getAttribute('style') ?? '';
    expect(style).not.toContain('-4px');
    expect(style).not.toContain('top:');
    expect(style).not.toContain('bottom:');
    expect(style).not.toContain('right:');
  });
});

describe('anchored overlay coordinate mode', () => {
  // Floating UI answers in the coordinates of the mode the panel is in when it measures it, not
  // the `strategy` it is asked for. Every surface's stylesheet says `position: fixed`, so a panel in
  // a dialog was first measured fixed and then written `absolute` with those viewport numbers.
  const answerInTheModeOf = (panel: HTMLElement, options: unknown) => {
    const relativeToDialog = panel.style.position === (options as { strategy: string }).strategy;
    return {
      ...(relativeToDialog ? { x: 21, y: 777 } : { x: 405, y: 793 }),
      placement: 'bottom-start',
      middlewareData: {},
    };
  };

  // happy-dom lays nothing out, and only a laid-out panel is measured: the fixture's panel takes
  // the width each test gives it.
  let widthOf = (_panel: HTMLElement) => 186;
  beforeEach(() => {
    widthOf = () => 186;
    Object.defineProperty(HTMLDivElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return widthOf(this);
      },
    });
  });
  afterEach(() => {
    delete (HTMLDivElement.prototype as { offsetWidth?: number }).offsetWidth;
  });

  test('computes again until the panel is as wide as where it was put leaves it', async () => {
    // Past 700px there is only room for 160px, and a centred panel's `left` follows its width.
    widthOf = (panel) => (Number.parseFloat(panel.style.left) > 700 ? 160 : 200);
    const answer = async (_anchor: Element, panel: HTMLElement) => ({
      x: 838 - panel.offsetWidth / 2,
      y: 18,
      placement: 'bottom-start',
      middlewareData: {},
    });
    computePositionSpy.mockImplementationOnce(answer).mockImplementationOnce(answer);
    render(AnchoredOverlayBoundaryFixture, { size: false });
    const panel = screen.getByTestId('panel');

    await waitFor(() => expect(panel.style.left).not.toBe(''));
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(panel.style.left).toBe('758px'));
  });

  test('puts back exactly the style of a panel whose template ignores the position', async () => {
    const found = 'position: absolute !important; left: 0px; top: 0px; color: red;';
    let measured = '';
    computePositionSpy.mockImplementationOnce(async (_anchor, panel) => {
      measured = panel.getAttribute('style') ?? '';
      throw new Error('no layout');
    });
    const view = render(AnchoredOverlayBoundaryFixture, { open: false, size: false });
    const panel = screen.getByTestId('panel');
    panel.setAttribute('style', found);

    await view.rerender({ open: true });
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    await waitFor(() => expect(panel.getAttribute('style')).toBe(found));
    expect(measured).not.toBe(found);
  });

  test('leaves no measuring style behind on a size overlay closed while it measures', async () => {
    let release = () => {};
    computePositionSpy.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { x: 21, y: 777, placement: 'bottom-start', middlewareData: {} };
    });
    const view = render(AnchoredOverlayBoundaryFixture);
    const panel = screen.getByTestId('panel');
    const styles = () => [panel.style.position, panel.style.left, panel.style.top];
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    expect(styles()).toEqual(['fixed', '0px', '0px']);

    await view.rerender({ open: false });
    expect(styles()).toEqual(['', '', '']);
    release();
    await settled();
    expect(styles()).toEqual(['', '', '']);
  });

  test('writes a first position in the mode the panel is in, inside a dialog', async () => {
    computePositionSpy.mockImplementationOnce(async (_anchor, panel, options) =>
      answerInTheModeOf(panel, options),
    );
    const dialog = document.body.appendChild(document.createElement('dialog'));
    render(AnchoredOverlayBoundaryFixture, { target: dialog, props: { size: false } });
    const panel = screen.getByTestId('panel');

    // The written position, not the origin the panel measures from.
    await waitFor(() => expect(panel.getAttribute('style')).toMatch(/left: (21|405)px/));
    expect([panel.style.position, panel.style.left, panel.style.top]).toEqual([
      'absolute',
      '21px',
      '777px',
    ]);
    dialog.remove();
  });

  test('measures at the width it writes, and leaves nothing behind when it writes nothing', async () => {
    const styles = (panel: HTMLElement) => [
      panel.style.position,
      panel.style.left,
      panel.style.top,
      panel.style.inlineSize,
    ];
    let measured: string[] = [];
    computePositionSpy.mockImplementationOnce(async (_anchor, panel) => {
      measured = styles(panel);
      throw new Error('no layout');
    });
    // A panel widened after it was measured was placed by its narrower width.
    const restore = stubPrototypeMethod(
      HTMLButtonElement.prototype,
      'getBoundingClientRect',
      () => ({ width: 136 }) as DOMRect,
    );
    try {
      render(AnchoredOverlayBoundaryFixture, { size: false, widthMode: 'match-anchor' });
      await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
      await waitFor(() => expect(styles(screen.getByTestId('panel'))).toEqual(['', '', '', '']));
      expect(measured).toEqual(['fixed', '0px', '0px', '136px']);
    } finally {
      restore();
    }
  });
});

describe('anchored overlay collision options', () => {
  test('carry one padding so flip, size and shift judge the same inset box', () => {
    expect(getAnchoredOverlayCollisionOptions(undefined, 8)).toEqual({ padding: 8 });
    expect(getAnchoredOverlayCollisionOptions(null, 12)).toEqual({ padding: 12 });
  });

  test('add the boundary only when one is given', () => {
    const boundary = document.createElement('div');
    expect(getAnchoredOverlayCollisionOptions(boundary, 8)).toEqual({ boundary, padding: 8 });
  });

  test('flip receives the same padding shift uses', async () => {
    render(AnchoredOverlayBoundaryFixture, {});
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(0);
    });
    const computeOptions = computePositionSpy.mock.calls[0]?.[2] as
      { middleware?: Array<{ name?: string; options?: { padding?: number } }> } | undefined;
    const middleware = computeOptions?.middleware ?? [];
    const flipPadding = middleware.find((entry) => entry.name === 'flip')?.options?.padding;
    const shiftPadding = middleware.find((entry) => entry.name === 'shift')?.options?.padding;
    expect(flipPadding).toBe(8);
    expect(flipPadding).toBe(shiftPadding);
  });

  // Only a panel that asks to may cover its trigger, only in a dialog, and only as far as
  // still touching it.
  test.each([
    ['bottom-start', true, 'cinder-anchored-covers-anchor', true],
    ['bottom-start', true, undefined, false],
    ['bottom-start', false, 'cinder-anchored-covers-anchor', false],
    ['left', true, 'cinder-anchored-covers-anchor', false],
  ] as const)(
    'a %s panel, in a dialog %s, with class %s, may be moved over its trigger: %s',
    async (placement, inDialog, panelClass, expected) => {
      const target = inDialog
        ? document.body.appendChild(document.createElement('dialog'))
        : document.body;
      render(AnchoredOverlayBoundaryFixture, { target, props: { placement, panelClass } });
      await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
      const computeOptions = computePositionSpy.mock.calls[0]?.[2] as
        | {
            middleware?: Array<{
              name?: string;
              options?: { crossAxis?: boolean; limiter?: unknown };
            }>;
          }
        | undefined;
      const shift = computeOptions?.middleware?.find((entry) => entry.name === 'shift');
      expect(shift?.options?.crossAxis).toBe(expected);
      expect(shift?.options?.limiter !== undefined).toBe(expected);
    },
  );

  test.each([
    ['left', 'end'],
    ['right-start', 'end'],
    ['bottom-start', undefined],
  ] as const)('a %s panel may fall back across its axis: %s', async (placement, direction) => {
    render(AnchoredOverlayBoundaryFixture, { placement });
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    const computeOptions = computePositionSpy.mock.calls[0]?.[2] as
      | {
          middleware?: Array<{ name?: string; options?: { fallbackAxisSideDirection?: string } }>;
        }
      | undefined;
    const flip = computeOptions?.middleware?.find((entry) => entry.name === 'flip');
    expect(flip?.options?.fallbackAxisSideDirection).toBe(direction);
  });
});

describe('anchored overlay placement locking', () => {
  // `autoUpdate` re-runs positioning whenever the panel resizes. For a surface whose
  // height tracks its content — CommandMenu's filtered list — that means every
  // keystroke gives `flip` a fresh chance to move the panel across its anchor.
  // These tests drive that second recompute directly by replaying the callback
  // `autoUpdate` was handed, which is the same path a real resize takes.
  function replayPositioningUpdate(): Promise<void> {
    const update = autoUpdateSpy.mock.calls[0]?.[2];
    if (update === undefined) {
      throw new Error('autoUpdate was never called, so there is no update callback to replay');
    }
    return Promise.resolve(update());
  }

  function middlewareNames(callIndex: number): string[] {
    const options = computePositionSpy.mock.calls[callIndex]?.[2] as
      { middleware?: Array<{ name?: string }> } | undefined;
    return (options?.middleware ?? []).map((entry) => entry.name ?? '');
  }

  function requestedPlacement(callIndex: number): string | undefined {
    const options = computePositionSpy.mock.calls[callIndex]?.[2] as
      { placement?: string } | undefined;
    return options?.placement;
  }

  test('holds the first resolved placement across later repositions when locked', async () => {
    render(AnchoredOverlayBoundaryFixture, { lockPlacement: true });
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(0);
    });

    // The opening resolve still negotiates collisions normally.
    expect(middlewareNames(0)).toContain('flip');

    await replayPositioningUpdate();
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(1);
    });

    // Afterwards the resolved placement is requested outright and `flip` is dropped.
    // Both halves matter: flip would override an explicitly requested placement, so
    // passing the placement without removing flip would not actually hold anything.
    expect(requestedPlacement(1)).toBe('bottom-start');
    expect(middlewareNames(1)).not.toContain('flip');
  });

  test('holds the placement across an anchor change, not just a resize', async () => {
    // The regression this pins: the lock originally lived inside the positioning
    // effect. That effect reads options.anchor(), so it reruns whenever the anchor's
    // identity changes — and CommandMenu's anchor is a $derived over the caret, so a
    // new object arrives on every keystroke. An effect-scoped lock therefore reset on
    // each character typed, retaking the flip decision exactly as often as before and
    // leaving the menu jumping: the fix was a no-op for the interaction it targeted.
    const { rerender } = render(AnchoredOverlayBoundaryFixture, {
      lockPlacement: true,
      virtualAnchor: true,
      anchorGeneration: 0,
    });
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(0);
    });
    expect(middlewareNames(0)).toContain('flip');

    // Bump the generation the way typing does — a brand new anchor object.
    await rerender({ lockPlacement: true, virtualAnchor: true, anchorGeneration: 1 });
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(1);
    });

    const latest = computePositionSpy.mock.calls.length - 1;
    expect(requestedPlacement(latest)).toBe('bottom-start');
    expect(middlewareNames(latest)).not.toContain('flip');
  });

  test('keeps re-deciding placement on every reposition when not locked', async () => {
    render(AnchoredOverlayBoundaryFixture);
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(0);
    });

    await replayPositioningUpdate();
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(1);
    });

    // Default behaviour is unchanged for every other anchored overlay in the library.
    expect(middlewareNames(0)).toContain('flip');
    expect(middlewareNames(1)).toContain('flip');
  });

  test('still constrains the panel to the space available on the locked side', async () => {
    // Locking gives up the flip rescue, so `size` has to carry the degradation: a panel
    // that no longer fits shrinks and scrolls rather than running off the viewport.
    render(AnchoredOverlayBoundaryFixture, { lockPlacement: true, size: true });
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(0);
    });

    await replayPositioningUpdate();
    await waitFor(() => {
      expect(computePositionSpy.mock.calls.length).toBeGreaterThan(1);
    });

    expect(middlewareNames(1)).toContain('size');
  });
});
