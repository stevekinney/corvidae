import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import Slider from './slider.svelte';
import type { SliderProps } from './slider.types.ts';

afterEach(cleanup);

const modes = [
  ['single', { mode: 'single', label: 'Tuner', value: 40, ticks: [20, 40, 60] }],
  ['range', { mode: 'range', label: 'Window', value: [20, 60], ticks: [20, 40, 60] }],
] as const satisfies readonly (readonly [string, SliderProps])[];

/** The track's markup without the fill and without Svelte's anchor comments. */
function trackWithoutFill(container: Element): string {
  const track = container.querySelector('.cinder-slider__track')!.cloneNode(true) as Element;
  track.querySelector('.cinder-slider__range')?.remove();
  return track.innerHTML.replaceAll(/<!--.*?-->/gu, '').replaceAll(/\s+/gu, ' ');
}

/** Drives one keyboard step, one mouse drag and one touch press, and records what came out. */
async function exercise(props: SliderProps) {
  const onValueChange = mock();
  const onValueCommit = mock();
  const { container, getAllByRole } = render(Slider, {
    ...props,
    onValueChange,
    onValueCommit,
  } as SliderProps);
  const track = container.querySelector<HTMLElement>('.cinder-slider__track')!;
  track.getBoundingClientRect = () => ({ width: 100, left: 0 }) as DOMRect;
  const thumb = getAllByRole('slider')[0]!;
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  for (const pointerType of ['mouse', 'touch']) {
    const pointer = (type: string, target: Element | Document, clientX: number) =>
      fireEvent(
        target,
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 1,
          button: 0,
          clientX,
          pointerType,
        }),
      );
    await pointer('pointerdown', track, pointerType === 'mouse' ? 10 : 95);
    await pointer('pointermove', document, pointerType === 'mouse' ? 50 : 40);
    await pointer('pointerup', document, pointerType === 'mouse' ? 50 : 40);
  }
  const aria = getAllByRole('slider').map((element) =>
    ['aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-label'].map((name) =>
      element.getAttribute(name),
    ),
  );
  return { changes: onValueChange.mock.calls, commits: onValueCommit.mock.calls, aria };
}

describe.each(modes)('rangeVisible in %s mode', (_name, props) => {
  test('false renders no fill and leaves the rest of the track as it was', () => {
    const shown = render(Slider, props as SliderProps);
    const expected = trackWithoutFill(shown.container);
    cleanup();
    const hidden = render(Slider, { ...props, rangeVisible: false } as SliderProps);
    // Counted, not compared to null: a failure would otherwise print the whole element graph.
    expect(hidden.container.querySelectorAll('.cinder-slider__range')).toHaveLength(0);
    expect(trackWithoutFill(hidden.container)).toBe(expected);
  });

  test('omitting it renders the fill, as true does', () => {
    const omitted = render(Slider, props as SliderProps);
    const omittedTrack = omitted.container.querySelector('.cinder-slider__track')!.innerHTML;
    expect(omitted.container.querySelectorAll('.cinder-slider__range')).toHaveLength(1);
    cleanup();
    const shown = render(Slider, { ...props, rangeVisible: true } as SliderProps);
    expect(shown.container.querySelector('.cinder-slider__track')!.innerHTML).toBe(omittedTrack);
  });

  test('pointer, touch and keyboard input, callbacks and ARIA values do not depend on it', async () => {
    const shown = await exercise(props as SliderProps);
    cleanup();
    const hidden = await exercise({ ...props, rangeVisible: false } as SliderProps);
    expect(shown.changes.length).toBeGreaterThan(2);
    expect(hidden).toEqual(shown);
  });
});
