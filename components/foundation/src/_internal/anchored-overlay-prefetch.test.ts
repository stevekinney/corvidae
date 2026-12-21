/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

// Isolated from anchored-overlay.test.ts on purpose: `@floating-ui/dom` dynamic imports are
// cached at the module level (both by `createAnchoredOverlay`'s own import cache AND by the
// JS runtime's import cache backing `mock.module`), so a factory-invocation counter is only
// meaningful if nothing else in this test file has imported the module first. Sharing a file
// with anchored-overlay.test.ts's many `open: true` fixture renders would warm the cache before
// this test ever runs, making "was the import already in flight before `open()` became true"
// unfalsifiable.
let floatingUiFactoryCalls = 0;

const computePositionSpy = mock(async () => ({
  x: 12,
  y: 18,
  placement: 'bottom-start',
  middlewareData: {},
}));
const autoUpdateSpy = mock((_anchor: Element, _panel: HTMLElement, update: () => void) => {
  update();
  return () => {};
});

mock.module('@floating-ui/dom', () => {
  floatingUiFactoryCalls += 1;
  return {
    arrow: () => ({ name: 'arrow', fn: () => ({}) }),
    autoUpdate: autoUpdateSpy,
    computePosition: computePositionSpy,
    flip: (options: unknown) => ({ name: 'flip', options, fn: () => ({}) }),
    offset: (options: unknown) => ({ name: 'offset', options, fn: () => ({}) }),
    shift: (options: unknown) => ({ name: 'shift', options, fn: () => ({}) }),
    size: (options: unknown) => ({ name: 'size', options, fn: () => ({}) }),
  };
});

const { cleanup, render, screen, waitFor } = await import('@testing-library/svelte');
const { default: AnchoredOverlayBoundaryFixture } =
  await import('../test/fixtures/anchored-overlay-boundary-fixture.svelte');

afterEach(() => {
  cleanup();
});

describe('anchored overlay Floating UI loading', () => {
  test('a closed overlay waits for first open and reuses the module on reopen', async () => {
    const view = render(AnchoredOverlayBoundaryFixture, { open: false });
    // Let mount effects and their dynamic imports settle before checking the idle state.
    await Bun.sleep(0);
    expect(floatingUiFactoryCalls).toBe(0);
    expect(computePositionSpy).not.toHaveBeenCalled();
    const panel = screen.getByTestId('panel');
    expect(panel.getAttribute('style') ?? '').not.toContain('position:');

    await view.rerender({ open: true });
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    expect(floatingUiFactoryCalls).toBe(1);

    await view.rerender({ open: false });
    computePositionSpy.mockClear();
    await view.rerender({ open: true });
    await waitFor(() => expect(computePositionSpy).toHaveBeenCalled());
    expect(floatingUiFactoryCalls).toBe(1);
  });
});
