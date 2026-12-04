import { expect, test } from 'bun:test';

test('phone styles keep the horizontal option’s painted height', async () => {
  const css = await Bun.file(new URL('./segmented-control.css', import.meta.url)).text();
  // The phone-only rule used to set the horizontal option minimum to the touch target itself.
  // The touch minimum now sizes the hit area and scroll-box room.
  expect(css).not.toMatch(/min-block-size:[^;]*var\(--cinder-touch-target-min\)/);
});
