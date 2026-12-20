import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, test } from 'bun:test';
import Binding from './gesture-binding.fixture.svelte';
afterEach(cleanup);
test('Escape restores parent bindings for a dial and both pad axes without callbacks', async () => {
  const { getByRole } = render(Binding);
  for (const name of ['Bound dial', 'Horizontal', 'Vertical']) {
    const control = getByRole('slider', { name });
    await fireEvent.keyDown(control, { key: 'ArrowUp', shiftKey: true });
    const output = getByRole('status', {
      name: name === 'Bound dial' ? 'Dial value' : 'Pad value',
    });
    const initial = name === 'Bound dial' ? '0.5' : '{"x":0.5,"y":0.5}';
    expect(output.textContent).not.toBe(initial);
    await fireEvent.keyDown(control, { key: 'Escape' });
    expect(output.textContent).toBe(initial);
  }
  expect(getByRole('group', { name: 'Bound pad' })).toBeTruthy();
});
for (const cancellation of ['Escape', 'pointercancel', 'lostpointercapture', 'blur'])
  test(`${cancellation} restores bound pad point without callbacks`, async () => {
    const { container, getByRole } = render(Binding);
    const surface = container.querySelector<HTMLElement>('.cinder-xy-pad__surface')!;
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
    await fireEvent(
      surface,
      new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        isPrimary: true,
        pointerId: 1,
        clientX: 75,
        clientY: 25,
      }),
    );
    const output = getByRole('status', { name: 'Pad value' });
    expect(output.textContent).toBe('{"x":0.75,"y":0.75}');
    if (cancellation === 'Escape') await fireEvent.keyDown(document, { key: 'Escape' });
    else if (cancellation === 'blur') await fireEvent.blur(window);
    else await fireEvent(document, new PointerEvent(cancellation, { bubbles: true, pointerId: 1 }));
    expect(output.textContent).toBe('{"x":0.5,"y":0.5}');
  });
