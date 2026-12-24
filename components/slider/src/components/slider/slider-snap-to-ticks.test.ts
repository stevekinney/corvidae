import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import Slider from './slider.svelte';
import type { SliderProps } from './slider.types.ts';

afterEach(cleanup);

const free = { min: 0, max: 50, ticks: [10, 26, 42], step: 0.5, snapToTicks: false } as const;

/** A slider whose track is one pixel per unit of value, with its keyboard and pointer helpers. */
function mount(props: Record<string, unknown>) {
  const onValueCommit = mock();
  const result = render(Slider, {
    label: 'Dial',
    value: 10,
    ...props,
    onValueCommit,
  } as unknown as SliderProps);
  const track = result.container.querySelector<HTMLElement>('.cinder-slider__track')!;
  track.getBoundingClientRect = () => ({ width: 50, left: 0 }) as DOMRect;
  const thumbs = result.getAllByRole('slider');
  const now = () => thumbs.map((thumb) => Number(thumb.getAttribute('aria-valuenow')));
  async function press(key: string, thumb = 0, shiftKey = false) {
    await fireEvent.keyDown(thumbs[thumb]!, { key, shiftKey });
    await fireEvent.keyUp(thumbs[thumb]!, { key, shiftKey });
  }
  async function drag(to: number, { from = to, thumb = 0, pointerType = 'mouse' } = {}) {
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
    await pointer('pointerdown', thumbs[thumb]!, from);
    await pointer('pointermove', document, to);
    await pointer('pointerup', document, to);
  }
  return { ...result, now, press, drag, onValueCommit };
}

describe.each(['mouse', 'touch'])('a %s drag with ticks that only mark', (pointerType) => {
  test('commits the value under the pointer, rounded to the step', async () => {
    const slider = mount(free);
    await slider.drag(18.5, { from: 10, pointerType });
    expect(slider.onValueCommit).toHaveBeenLastCalledWith(18.5);
    await slider.drag(31.7, { from: 18.5, pointerType });
    expect(slider.onValueCommit).toHaveBeenLastCalledWith(31.5);
  });
});

test('arrow, page, Home and End keys follow step and pageStep, not the ticks', async () => {
  const slider = mount({ ...free, pageStep: 5 });
  for (const [key, expected] of [
    ['ArrowRight', 10.5],
    ['ArrowUp', 11],
    ['ArrowLeft', 10.5],
    ['ArrowDown', 10],
    ['PageUp', 15],
    ['PageDown', 10],
    ['End', 50],
    ['Home', 0],
  ] as const) {
    await slider.press(key);
    expect([key, slider.now()]).toEqual([key, [expected]]);
  }
});

test('Shift+arrow moves a continuous slider by fineStep, not to the next tick', async () => {
  const slider = mount({ ...free, step: 0, fineStep: 0.1 });
  await slider.press('ArrowRight', 0, true);
  expect(slider.now()[0]).toBeCloseTo(10.1, 12);
});

test('both thumbs of a range follow the same rule, by key and by pointer', async () => {
  const slider = mount({ ...free, mode: 'range', value: [10, 42] });
  await slider.press('ArrowRight', 0);
  await slider.press('ArrowLeft', 1);
  expect(slider.now()).toEqual([10.5, 41.5]);
  await slider.drag(18.5, { from: 10.5, thumb: 0 });
  expect(slider.onValueCommit).toHaveBeenLastCalledWith([18.5, 41.5]);
  await slider.drag(33, { from: 41.5, thumb: 1, pointerType: 'touch' });
  expect(slider.onValueCommit).toHaveBeenLastCalledWith([18.5, 33]);
});

test.each([
  ['single', { value: 10 }],
  ['range', { mode: 'range', value: [10, 42] }],
])('the marks sit in the same places either way in %s mode', (_mode, props) => {
  const places = (snapToTicks: boolean) => {
    const slider = mount({ ...free, ...props, snapToTicks });
    const marks = [...slider.container.querySelectorAll<HTMLElement>('.cinder-slider__tick')].map(
      (mark) => mark.getAttribute('style'),
    );
    cleanup();
    return marks;
  };
  expect(places(false)).toHaveLength(3);
  expect(places(false)).toEqual(places(true));
});

test('omitting snapToTicks still snaps pointer and keys to the ticks', async () => {
  const slider = mount({ ...free, snapToTicks: undefined });
  await slider.press('ArrowRight');
  expect(slider.now()).toEqual([26]);
  await slider.drag(12, { from: 26 });
  expect(slider.onValueCommit).toHaveBeenLastCalledWith(10);
});
