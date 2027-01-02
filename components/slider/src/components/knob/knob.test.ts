import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, mock, test } from 'bun:test';
import AudioBindings from './audio-bindings.test.svelte';
import Knob from './knob.svelte';
afterEach(cleanup);
test('the dial displays its live value while preserving slider semantics', async () => {
  const { getByRole, container } = render(Knob, { label: 'Mix', value: 43 });
  const control = getByRole('slider', { name: 'Mix' });
  const value = control.querySelector('.cinder-knob__value');
  expect(value?.textContent).toBe('43');
  expect(container.querySelectorAll('.cinder-knob__value')).toHaveLength(1);
  await fireEvent.keyDown(control, { key: 'ArrowUp' });
  expect(control.getAttribute('aria-valuenow')).toBe('44');
  expect(value?.textContent).toBe('44');
  await fireEvent.keyUp(control, { key: 'ArrowUp' });
});
test('parent and audio controls update each other through bindings', async () => {
  const { getByRole, getByTestId } = render(AudioBindings);
  const knob = getByRole('slider', { name: 'Knob' });
  const x = getByRole('slider', { name: 'X' });
  const y = getByRole('slider', { name: 'Y' });
  await fireEvent.keyDown(knob, { key: 'ArrowUp' });
  await fireEvent.keyUp(knob, { key: 'ArrowUp' });
  await fireEvent.keyDown(x, { key: 'ArrowRight' });
  await fireEvent.keyUp(x, { key: 'ArrowRight' });
  expect(getByTestId('values').textContent).toBe('1,1,5');
  await fireEvent.click(getByRole('button', { name: 'Set values' }));
  expect(knob.getAttribute('aria-valuenow')).toBe('-3');
  expect((x as HTMLInputElement).value).toBe('-2');
  expect((y as HTMLInputElement).value).toBe('7');
});
test('omitted value starts at the minimum and an explicit zero is preserved', async () => {
  const onValueChange = mock();
  const onValueCommit = mock();
  const result = render(Knob, { label: 'Mix', min: -10, max: 10, onValueChange, onValueCommit });
  const control = result.getByRole('slider');
  expect(control.getAttribute('aria-valuenow')).toBe('-10');
  await result.rerender({ min: -15 });
  expect(control.getAttribute('aria-valuenow')).toBe('-15');
  await result.rerender({ value: 0 });
  expect(control.getAttribute('aria-valuenow')).toBe('0');
  await fireEvent.keyDown(control, { key: 'ArrowUp' });
  expect(control.getAttribute('aria-valuenow')).toBe('1');
  await fireEvent.keyUp(control, { key: 'ArrowUp' });
  expect(onValueChange).toHaveBeenCalledWith(1);
  expect(onValueCommit).toHaveBeenCalledWith(1);
});
function mount(step = 0) {
  const onValueChange = mock();
  const onValueCommit = mock();
  const onValueCancel = mock();
  const result = render(Knob, {
    label: 'Mix',
    value: 0.5,
    min: 0,
    max: 1,
    step,
    onValueChange,
    onValueCommit,
    onValueCancel,
  });
  return {
    ...result,
    control: result.getByRole('slider'),
    onValueChange,
    onValueCommit,
    onValueCancel,
  };
}
test('continuous fine keyboard previews and blur settles once', async () => {
  const { control, onValueChange, onValueCommit } = mount();
  await fireEvent.keyDown(control, { key: 'ArrowUp', shiftKey: true });
  expect(onValueChange).toHaveBeenLastCalledWith(0.501);
  await fireEvent.blur(control);
  await fireEvent.keyUp(control, { key: 'ArrowUp' });
  expect(onValueCommit).toHaveBeenCalledTimes(1);
  expect(onValueCommit).toHaveBeenCalledWith(0.501);
});
test('fractional steps remain discrete and End reaches the bound', async () => {
  const { control, onValueChange } = mount(1 / 110);
  await fireEvent.keyDown(control, { key: 'Home' });
  await fireEvent.keyUp(control, { key: 'Home' });
  await fireEvent.keyDown(control, { key: 'ArrowUp' });
  await fireEvent.keyUp(control, { key: 'ArrowUp' });
  expect(onValueChange.mock.calls.at(-1)?.[0]).toBeCloseTo(1 / 110, 14);
  await fireEvent.keyDown(control, { key: 'End' });
  expect(control.getAttribute('aria-valuenow')).toBe('1');
});
for (const cancel of ['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'teardown']) {
  test(`${cancel} cancels owning touch preview`, async () => {
    const { control, unmount, onValueCommit, onValueCancel } = mount();
    const pointer = (target: Node, type: string, pointerId = 1, clientY = 80) =>
      fireEvent(
        target,
        new PointerEvent(type, {
          bubbles: true,
          pointerId,
          clientY,
          button: 0,
          pointerType: 'touch',
          isPrimary: true,
        }),
      );
    await pointer(control, 'pointerdown', 1, 100);
    await pointer(document, 'pointermove');
    await pointer(document, 'pointerup', 2);
    expect(onValueCommit).not.toHaveBeenCalled();
    if (cancel === 'Escape') await fireEvent.keyDown(control, { key: 'Escape' });
    else if (cancel === 'blur') await fireEvent.blur(window);
    else if (cancel === 'teardown') unmount();
    else await pointer(document, cancel);
    expect(onValueCancel).toHaveBeenCalledTimes(1);
    expect(onValueCancel).toHaveBeenCalledWith(0.5);
    if (cancel !== 'teardown') expect(control.getAttribute('aria-valuenow')).toBe('0.5');
    expect(onValueCommit).not.toHaveBeenCalled();
  });
}
test('optional editing, assignment and focus events preserve application actions', async () => {
  const onEdit = mock();
  const onAssign = mock();
  const onfocus = mock();
  const { getByRole } = render(Knob, {
    label: 'Mix',
    labelVisible: false,
    valueVisible: false,
    onEdit,
    onAssign,
    onfocus,
  });
  const control = getByRole('slider', { name: 'Mix' });
  await fireEvent.focus(control);
  await fireEvent.keyDown(control, { key: 'Enter' });
  await fireEvent.doubleClick(control);
  await fireEvent.contextMenu(control);
  expect(onEdit).toHaveBeenCalledTimes(2);
  expect(onAssign).toHaveBeenCalledTimes(1);
  expect(onfocus).toHaveBeenCalledTimes(1);
});
