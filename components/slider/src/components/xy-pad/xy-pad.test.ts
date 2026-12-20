import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, mock, test } from 'bun:test';
import XyPad from './xy-pad.svelte';
afterEach(cleanup);
function mount() {
  const onValueChange = mock();
  const onValueCommit = mock();
  const onValueCancel = mock();
  const result = render(XyPad, {
    label: 'Position',
    x: { label: 'Horizontal', min: -1, max: 1, step: 0 },
    y: { label: 'Vertical', min: 100, max: 200, step: 5 },
    value: { x: 0, y: 150 },
    onValueChange,
    onValueCommit,
    onValueCancel,
  });
  const surface = result.container.querySelector<HTMLElement>('.cinder-xy-pad__surface')!;
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
  return { ...result, surface, onValueChange, onValueCommit, onValueCancel };
}
const pointer = (target: Node, type: string, pointerId = 1) =>
  fireEvent(
    target,
    new PointerEvent(type, {
      bubbles: true,
      pointerId,
      clientX: 75,
      clientY: 25,
      button: 0,
      pointerType: 'touch',
      isPrimary: true,
    }),
  );
test('independent native axis bounds and continuous fine keyboard motion', async () => {
  const { getByRole, onValueChange, onValueCommit } = mount();
  const horizontal = getByRole('slider', { name: 'Horizontal' });
  await fireEvent.keyDown(horizontal, { key: 'ArrowRight', shiftKey: true });
  expect(onValueChange).toHaveBeenLastCalledWith({ x: 0.002, y: 150 });
  await fireEvent.keyUp(horizontal, { key: 'ArrowRight' });
  expect(onValueCommit).toHaveBeenLastCalledWith({ x: 0.002, y: 150 });
  const vertical = getByRole('slider', { name: 'Vertical' });
  await fireEvent.keyDown(vertical, { key: 'ArrowUp' });
  await fireEvent.keyUp(vertical, { key: 'ArrowUp' });
  expect(onValueCommit).toHaveBeenLastCalledWith({ x: 0.002, y: 155 });
});
for (const cancellation of [false, true])
  test(`touch ${cancellation ? 'cancel' : 'commit'} settles both axes once`, async () => {
    const { surface, onValueChange, onValueCommit, onValueCancel } = mount();
    await pointer(surface, 'pointerdown');
    expect(onValueChange).toHaveBeenLastCalledWith({ x: 0.5, y: 175 });
    await pointer(document, 'pointerup', 2);
    expect(onValueCommit).not.toHaveBeenCalled();
    await pointer(document, cancellation ? 'pointercancel' : 'pointerup');
    await pointer(document, 'pointerup');
    if (cancellation) {
      expect(onValueCancel).toHaveBeenCalledWith({ x: 0, y: 150 });
      expect(onValueCommit).not.toHaveBeenCalled();
    } else {
      expect(onValueCommit).toHaveBeenCalledTimes(1);
      expect(onValueCommit).toHaveBeenCalledWith({ x: 0.5, y: 175 });
    }
  });

test('an axis pressed at its limit leaves the pad free for the next pointer', async () => {
  const { getByRole, surface, onValueChange, onValueCommit } = mount();
  const horizontal = getByRole('slider', { name: 'Horizontal' });
  await fireEvent.keyDown(horizontal, { key: 'End' });
  await fireEvent.keyUp(horizontal, { key: 'End' });
  await fireEvent.keyDown(horizontal, { key: 'ArrowRight' });
  await fireEvent.keyUp(horizontal, { key: 'ArrowRight' });
  await pointer(surface, 'pointerdown');
  await pointer(document, 'pointerup');
  expect(onValueCommit).toHaveBeenLastCalledWith({ x: 0.5, y: 175 });
  expect(onValueChange).toHaveBeenCalledTimes(2);
});
