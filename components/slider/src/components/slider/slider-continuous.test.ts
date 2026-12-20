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
