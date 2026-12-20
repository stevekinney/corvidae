import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, mock, test } from 'bun:test';
import Slider from './slider.svelte';
afterEach(cleanup);
test('continuous slider supports fine keys without rounding or generating step ticks', async () => {
  const onValueChange = mock();
  const { getByRole } = render(Slider, {
    mode: 'single',
    label: 'Position',
    min: 0,
    max: 1,
    step: 0,
    fineStep: 0.001,
    ticks: true,
    value: 0.5,
    onValueChange,
  });
  const control = getByRole('slider');
  await fireEvent.keyDown(control, { key: 'ArrowRight', shiftKey: true });
  await fireEvent.keyUp(control, { key: 'ArrowRight' });
  expect(onValueChange).toHaveBeenLastCalledWith(0.501);
  await fireEvent.keyDown(control, { key: 'ArrowRight' });
  expect(onValueChange).toHaveBeenLastCalledWith(0.511);
});

for (const step of [0, 0.01]) {
  test(`fine pointer movement accumulates unsnapped deltas with step ${step}`, async () => {
    const { getByRole, container } = render(Slider, {
      mode: 'single',
      label: 'Position',
      min: 0,
      max: 1,
      step,
      fineStep: 0.001,
      value: 0.5,
    });
    const control = getByRole('slider');
    const track = container.querySelector<HTMLElement>('.cinder-slider__track')!;
    track.getBoundingClientRect = () => ({ width: 100, left: 0 }) as DOMRect;
    const pointer = (type: string, x: number, shiftKey = false) =>
      fireEvent(
        type === 'pointerdown' ? control : document,
        new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x, shiftKey }),
      );
    await pointer('pointerdown', 50);
    await pointer('pointermove', 60, true);
    expect(Number(control.getAttribute('aria-valuenow'))).toBeCloseTo(0.51, 12);
    await pointer('pointermove', 60, false);
    expect(Number(control.getAttribute('aria-valuenow'))).toBeCloseTo(0.51, 12);
    await pointer('pointermove', 70, false);
    expect(Number(control.getAttribute('aria-valuenow'))).toBeCloseTo(0.61, 12);
    await pointer('pointermove', 70, true);
    await pointer('pointermove', 71, true);
    expect(Number(control.getAttribute('aria-valuenow'))).toBeCloseTo(
      step === 0 ? 0.611 : 0.61,
      12,
    );
    await pointer('pointerup', 71, true);
  });
}

test('default dragging remains absolute without fineStep', async () => {
  const { getByRole, container } = render(Slider, {
    mode: 'single',
    label: 'Default',
    min: 0,
    max: 1,
    step: 0,
    value: 0.5,
  });
  const control = getByRole('slider');
  container.querySelector<HTMLElement>('.cinder-slider__track')!.getBoundingClientRect = () =>
    ({ width: 100, left: 0 }) as DOMRect;
  await fireEvent(
    control,
    new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: 50 }),
  );
  await fireEvent(
    document,
    new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 60, shiftKey: true }),
  );
  expect(Number(control.getAttribute('aria-valuenow'))).toBeCloseTo(0.6, 12);
});

test('explicit ticks constrain continuous pointer previews and commits just like keys', async () => {
  const onValueChange = mock();
  const onValueCommit = mock();
  const { getByRole, container } = render(Slider, {
    mode: 'single',
    label: 'Position',
    min: 0,
    max: 1,
    step: 0,
    ticks: [0, 0.5, 1],
    value: 0,
    onValueChange,
    onValueCommit,
  });
  const track = container.querySelector<HTMLElement>('.cinder-slider__track')!;
  track.getBoundingClientRect = () => ({ width: 100, left: 0 }) as DOMRect;
  const pointer = { bubbles: true, pointerId: 1, button: 0, clientX: 37 };
  await fireEvent(track, new PointerEvent('pointerdown', pointer));
  await fireEvent(document, new PointerEvent('pointerup', pointer));
  expect(onValueChange).toHaveBeenLastCalledWith(0.5);
  expect(onValueCommit).toHaveBeenLastCalledWith(0.5);
  const control = getByRole('slider');
  await fireEvent.keyDown(control, { key: 'ArrowRight' });
  await fireEvent.keyUp(control, { key: 'ArrowRight' });
  expect(onValueCommit).toHaveBeenLastCalledWith(1);
});
