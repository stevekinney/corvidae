import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, mock, test } from 'bun:test';
import XyPad from './xy-pad.svelte';
import type { XyPadValue } from './xy-pad.types.ts';
afterEach(cleanup);
test('omitted values start at independent minima and explicit zero is preserved', async () => {
  const onValueChange = mock();
  const onValueCommit = mock();
  const result = render(XyPad, {
    label: 'Position',
    x: { label: 'Horizontal', min: -10, max: 10 },
    y: { label: 'Vertical', min: 5, max: 20 },
    onValueChange,
    onValueCommit,
  });
  const horizontal = result.getByRole('slider', { name: 'Horizontal' });
  const vertical = result.getByRole('slider', { name: 'Vertical' });
  expect((horizontal as HTMLInputElement).value).toBe('-10');
  expect((vertical as HTMLInputElement).value).toBe('5');
  await result.rerender({ x: { label: 'Horizontal', min: -15, max: 10 } });
  expect((horizontal as HTMLInputElement).value).toBe('-15');
  await result.rerender({ value: { x: 0, y: 8 } });
  expect((horizontal as HTMLInputElement).value).toBe('0');
  await fireEvent.keyDown(horizontal, { key: 'ArrowRight' });
  expect((horizontal as HTMLInputElement).value).toBe('1');
  expect((vertical as HTMLInputElement).value).toBe('8');
  await fireEvent.keyUp(horizontal, { key: 'ArrowRight' });
  expect(onValueChange).toHaveBeenCalledWith({ x: 1, y: 8 });
  expect(onValueCommit).toHaveBeenCalledWith({ x: 1, y: 8 });
});
function mount(value: XyPadValue = { x: 0, y: 150 }) {
  const onValueChange = mock();
  const onValueCommit = mock();
  const onValueCancel = mock();
  const result = render(XyPad, {
    label: 'Position',
    x: { label: 'Horizontal', min: -1, max: 1, step: 0 },
    y: { label: 'Vertical', min: 100, max: 200, step: 5 },
    value,
    onValueChange,
    onValueCommit,
    onValueCancel,
  });
  const surface = result.container.querySelector<HTMLElement>('.cinder-xy-pad__surface')!;
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 118, height: 118 }) as DOMRect;
  surface.style.border = '1px solid black';
  const crosshair = surface.querySelector<HTMLElement>('.cinder-xy-pad__crosshair')!;
  crosshair.getBoundingClientRect = () => ({ width: 16, height: 16 }) as DOMRect;
  return { ...result, surface, onValueChange, onValueCommit, onValueCancel };
}
const pointer = (target: Node, type: string, pointerId = 1) =>
  fireEvent(
    target,
    new PointerEvent(type, {
      bubbles: true,
      pointerId,
      clientX: 84,
      clientY: 34,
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

function point(target: Node, type: string, clientX: number, clientY: number, shiftKey = false) {
  return fireEvent(
    target,
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      button: 0,
      isPrimary: true,
      clientX,
      clientY,
      shiftKey,
    }),
  );
}

test('pointer interaction keeps the focused axis enabled and retains successive values', async () => {
  const { surface, getByRole, onValueCommit } = mount();
  const horizontal = getByRole('slider', { name: 'Horizontal' }) as HTMLInputElement;
  await point(surface, 'pointerdown', 84, 34);
  expect(document.activeElement).toBe(horizontal);
  expect(horizontal.disabled).toBe(false);
  await point(document, 'pointerup', 84, 34);
  await point(surface, 'pointerdown', 34, 84);
  await point(document, 'pointermove', 59, 59);
  await point(document, 'pointerup', 59, 59);
  expect(onValueCommit).toHaveBeenLastCalledWith({ x: 0, y: 150 });
});

for (const value of [
  { x: -1, y: 100 },
  { x: 1, y: 200 },
]) {
  test(`stationary marker press at ${value.x}, ${value.y} never writes or commits`, async () => {
    const { surface, onValueChange, onValueCommit, onValueCancel } = mount(value);
    const clientX = value.x === -1 ? 9 : 109;
    const clientY = value.y === 100 ? 109 : 9;
    await point(surface, 'pointerdown', clientX, clientY);
    await point(document, 'pointerup', clientX, clientY);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(onValueCommit).not.toHaveBeenCalled();
    expect(onValueCancel).not.toHaveBeenCalled();
  });
}

test('direct placement and deltas share marker center travel including surface borders', async () => {
  const { surface, onValueChange, onValueCommit } = mount();
  surface.getBoundingClientRect = () => ({ left: 20, top: 30, width: 118, height: 218 }) as DOMRect;
  await point(surface, 'pointerdown', 54, 89);
  expect(onValueChange).toHaveBeenLastCalledWith({ x: -0.5, y: 175 });
  await point(document, 'pointermove', 79, 139);
  expect(onValueChange).toHaveBeenLastCalledWith({ x: 0, y: 150 });
  await point(document, 'pointermove', 129, 39);
  await point(document, 'pointerup', 129, 39);
  expect(onValueCommit).toHaveBeenLastCalledWith({ x: 1, y: 200 });
});

test('Shift changes preserve incremental fine movement on marker center travel', async () => {
  const { surface, onValueChange, onValueCommit } = mount();
  await point(surface, 'pointerdown', 59, 59, true);
  expect(onValueChange).not.toHaveBeenCalled();
  await point(document, 'pointermove', 69, 59, true);
  expect(onValueChange).toHaveBeenLastCalledWith({ x: 0.02, y: 150 });
  await point(document, 'pointermove', 94, 59);
  expect(onValueChange).toHaveBeenLastCalledWith({ x: 0.52, y: 150 });
  await point(document, 'pointerup', 94, 59);
  expect(onValueCommit).toHaveBeenLastCalledWith({ x: 0.52, y: 150 });
});

for (const extent of [0, 18]) {
  test(`a surface extent of ${extent} has no marker travel and never writes`, async () => {
    const { surface, onValueChange, onValueCommit, onValueCancel } = mount();
    surface.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: extent, height: extent }) as DOMRect;
    await point(surface, 'pointerdown', 10, 10);
    await point(document, 'pointermove', 20, 20);
    await point(document, 'pointerup', 20, 20);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(onValueCommit).not.toHaveBeenCalled();
    expect(onValueCancel).not.toHaveBeenCalled();
  });
}

test('grabbing a fractional marker position preserves its value until movement', async () => {
  const initial = { x: 0.123, y: 150 };
  const { surface, onValueChange, onValueCommit, onValueCancel } = mount(initial);
  const marker = surface.querySelector<HTMLElement>('.cinder-xy-pad__crosshair')!;
  // Grab away from its fractional center, as a rounded physical pointer coordinate can do.
  await point(marker, 'pointerdown', 66, 60);
  await point(document, 'pointermove', 66, 60);
  await point(document, 'pointerup', 66, 60);
  expect(onValueChange).not.toHaveBeenCalled();
  expect(onValueCommit).not.toHaveBeenCalled();
  expect(onValueCancel).not.toHaveBeenCalled();
  await point(marker, 'pointerdown', 66, 60);
  await point(document, 'pointermove', 67, 60);
  expect(onValueChange).toHaveBeenCalledTimes(1);
  expect(onValueChange.mock.calls[0]![0].x).toBeCloseTo(0.143, 12);
  await point(document, 'pointerup', 67, 60);
  expect(onValueCommit).toHaveBeenCalledTimes(1);
});
