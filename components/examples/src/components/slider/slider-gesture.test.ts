import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, expect, mock, test } from 'bun:test';
setupHappyDom();
const { fireEvent, render, cleanup } = await import('@testing-library/svelte');
const { default: Slider } = await import('@lostgradient/slider/components/slider/slider.svelte');
// Compile the public example once outside the per-test clock, like Slider's other fixtures.
const { default: ReversiblePreview } = await import('./examples/reversible-preview.example.svelte');
afterEach(cleanup);
function pointer(target: Node, type: string, pointerId = 1, clientX = 80) {
  return fireEvent(
    target,
    new PointerEvent(type, { bubbles: true, pointerId, clientX, button: 0, pointerType: 'touch' }),
  );
}
function mount() {
  const onValueChange = mock();
  const onValueCommit = mock();
  const onValueCancel = mock();
  const result = render(Slider, {
    props: { label: 'Volume', value: 20, onValueChange, onValueCommit, onValueCancel },
  });
  const track = result.container.querySelector<HTMLElement>('.cinder-slider__track')!;
  track.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
  const thumb = result.container.querySelector<HTMLElement>('input[type="range"]')!;
  return { ...result, thumb, onValueChange, onValueCommit, onValueCancel };
}
test('only the owning pointer release settles a changed preview once', async () => {
  const { thumb, onValueChange, onValueCommit } = mount();
  await pointer(thumb, 'pointerdown');
  await pointer(document, 'pointermove');
  expect(onValueChange).toHaveBeenLastCalledWith(80);
  await fireEvent.keyUp(thumb, { key: 'Shift' });
  await pointer(document, 'pointerup', 2);
  expect(onValueCommit).not.toHaveBeenCalled();
  await pointer(document, 'pointerup');
  await pointer(document, 'pointerup');
  expect(onValueCommit).toHaveBeenCalledTimes(1);
  expect(onValueCommit).toHaveBeenCalledWith(80);
});
for (const cancellation of ['Escape', 'pointercancel', 'lostpointercapture', 'teardown']) {
  test(`${cancellation} abandons preview without restarting on movement`, async () => {
    const { thumb, unmount, onValueCommit, onValueCancel, onValueChange } = mount();
    await pointer(thumb, 'pointerdown');
    await pointer(document, 'pointermove');
    if (cancellation === 'Escape') await fireEvent.keyDown(thumb, { key: 'Escape' });
    else if (cancellation === 'teardown') unmount();
    else await pointer(thumb, cancellation);
    expect(onValueCancel).toHaveBeenCalledWith(20);
    await pointer(document, 'pointermove', 1, 90);
    await pointer(document, 'pointerup');
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueCancel).toHaveBeenCalledTimes(1);
    expect(onValueCommit).not.toHaveBeenCalled();
  });
}
test('unchanged tap produces no edit', async () => {
  const { thumb, onValueCommit, onValueCancel, onValueChange } = mount();
  await pointer(thumb, 'pointerdown');
  await pointer(document, 'pointerup');
  expect(onValueChange).not.toHaveBeenCalled();
  expect(onValueCommit).not.toHaveBeenCalled();
  expect(onValueCancel).not.toHaveBeenCalled();
});
test('repeated arrows then blur and keyup settle once', async () => {
  const { thumb, onValueCommit } = mount();
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  await fireEvent.keyDown(thumb, { key: 'ArrowRight', repeat: true });
  await fireEvent.focusOut(thumb);
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  expect(onValueCommit).toHaveBeenCalledTimes(1);
  expect(onValueCommit).toHaveBeenCalledWith(22);
});

test('range touch completion preserves endpoint order, focus and accessible text', async () => {
  const onValueCommit = mock();
  const { container } = render(Slider, {
    props: {
      label: 'Price',
      mode: 'range',
      value: [20, 80],
      valueText: (value: number) => `${value} dollars`,
      onValueCommit,
    },
  });
  const track = container.querySelector<HTMLElement>('.cinder-slider__track')!;
  track.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
  const thumb = container.querySelector<HTMLElement>('input[type="range"]')!;
  await pointer(thumb, 'pointerdown');
  await pointer(document, 'pointermove', 2, 100);
  expect((thumb as HTMLInputElement).value).toBe('20');
  await pointer(document, 'pointermove', 1, 100);
  expect(thumb.getAttribute('aria-valuetext')).toBe('80 dollars');
  expect(document.activeElement).toBe(thumb);
  await pointer(document, 'pointerup');
  expect(onValueCommit).toHaveBeenCalledWith([80, 80]);
});

test('keyboard cancellation ignores orphan repeats and allows a fresh held-key gesture', async () => {
  const { thumb, onValueCancel, onValueCommit, onValueChange } = mount();
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  expect((thumb as HTMLInputElement).value).toBe('21');
  await fireEvent.keyDown(thumb, { key: 'Escape' });
  expect((thumb as HTMLInputElement).value).toBe('20');
  await fireEvent.keyDown(thumb, { key: 'ArrowRight', repeat: true });
  await fireEvent.keyDown(thumb, { key: 'ArrowRight', repeat: true });
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  expect((thumb as HTMLInputElement).value).toBe('20');
  expect(onValueChange).toHaveBeenCalledTimes(1);
  expect(onValueCancel).toHaveBeenCalledTimes(1);
  expect(onValueCancel).toHaveBeenCalledWith(20);
  expect(onValueCommit).not.toHaveBeenCalled();
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  expect((thumb as HTMLInputElement).value).toBe('21');
  await fireEvent.keyDown(thumb, { key: 'ArrowRight', repeat: true });
  expect((thumb as HTMLInputElement).value).toBe('22');
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  expect(onValueCommit).toHaveBeenCalledTimes(1);
  expect(onValueCommit).toHaveBeenCalledWith(22);
});

test('mouse track click completes the preview and ignores secondary button drags', async () => {
  const { container, onValueCommit } = mount();
  const track = container.querySelector<HTMLElement>('.cinder-slider__track')!;
  await fireEvent(
    track,
    new PointerEvent('pointerdown', { bubbles: true, pointerId: 5, button: 2, clientX: 60 }),
  );
  await pointer(document, 'pointerup', 5);
  expect(onValueCommit).not.toHaveBeenCalled();
  await fireEvent(
    track,
    new PointerEvent('pointerdown', {
      bubbles: true,
      pointerId: 5,
      pointerType: 'mouse',
      button: 0,
      clientX: 60,
    }),
  );
  await pointer(document, 'pointerup', 5);
  expect(onValueCommit).toHaveBeenCalledWith(60);
});

test('pointer blur cancels once and later movement or release cannot commit', async () => {
  const { thumb, onValueCancel, onValueCommit, onValueChange } = mount();
  await pointer(thumb, 'pointerdown');
  await pointer(document, 'pointermove');
  await fireEvent.focusOut(thumb);
  await pointer(document, 'pointermove', 1, 90);
  await pointer(document, 'pointerup');
  expect(onValueCancel).toHaveBeenCalledTimes(1);
  expect(onValueCancel).toHaveBeenCalledWith(20);
  expect(onValueCommit).not.toHaveBeenCalled();
  expect(onValueChange).toHaveBeenCalledTimes(1);
});

test('separate value keys settle independently and returning to the starting value cancels', async () => {
  const { thumb, onValueCommit, onValueCancel } = mount();
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  await fireEvent.keyDown(thumb, { key: 'ArrowLeft' });
  await fireEvent.keyUp(thumb, { key: 'ArrowLeft' });
  expect(onValueCommit.mock.calls).toEqual([[21], [20]]);
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  await fireEvent.keyDown(thumb, { key: 'ArrowLeft' });
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  await fireEvent.keyUp(thumb, { key: 'ArrowLeft' });
  await fireEvent.focusOut(thumb);
  expect(onValueCommit).toHaveBeenCalledTimes(2);
  expect(onValueCancel).toHaveBeenCalledTimes(1);
  expect(onValueCancel).toHaveBeenCalledWith(20);
});

test('reversible preview example saves one gesture and undoes it once', async () => {
  const { getByRole, getByText } = render(ReversiblePreview);
  const thumb = getByRole('slider');
  const undo = getByRole('button', { name: 'Undo last change' }) as HTMLButtonElement;
  expect(undo.disabled).toBe(true);
  await fireEvent.keyDown(thumb, { key: 'ArrowRight' });
  getByText('Preview: 41. Saved: 40.');
  await fireEvent.keyUp(thumb, { key: 'ArrowRight' });
  getByText('Preview: 41. Saved: 41.');
  await fireEvent.click(undo);
  getByText('Preview: 40. Saved: 40.');
  expect(undo.disabled).toBe(true);
});

test('pointer preview returning to its starting value cancels once instead of committing', async () => {
  const { thumb, onValueCommit, onValueCancel, onValueChange } = mount();
  await pointer(thumb, 'pointerdown', 1, 20);
  await pointer(document, 'pointermove', 1, 80);
  await pointer(document, 'pointermove', 1, 20);
  await pointer(document, 'pointerup', 1, 20);
  await pointer(document, 'pointerup', 1, 20);
  expect(onValueChange.mock.calls).toEqual([[80], [20]]);
  expect(onValueCancel).toHaveBeenCalledTimes(1);
  expect(onValueCancel).toHaveBeenCalledWith(20);
  expect(onValueCommit).not.toHaveBeenCalled();
});
