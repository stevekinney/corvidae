import { expect, test } from 'bun:test';

test('keeps disclosure controls reachable without moving the chevron from its first text line', async () => {
  const css = await Bun.file(new URL('./disclosure-trigger.css', import.meta.url)).text();

  expect(css).toMatch(
    /\.cinder-disclosure-trigger__chevron\s*\{[^}]*margin-block-start:\s*calc\(/s,
  );
  expect(css).toMatch(
    /\.cinder-disclosure-trigger::before\s*\{[^}]*position:\s*absolute[^}]*inset-block-start:\s*var\(--_cinder-disclosure-hit-block-start\)[^}]*inset-inline:\s*0[^}]*margin-inline-start:\s*min\(0px,\s*calc\(100% - var\(--_cinder-disclosure-hit-target\)\)\)/s,
  );
  expect(css).toMatch(
    /@media \(any-pointer: coarse\)\s*\{\s*\.cinder-disclosure-trigger\s*\{[^}]*--_cinder-disclosure-hit-target:\s*var\(--cinder-touch-target-min\)/s,
  );
});

test('the trigger shows a hover and a pressed state, not only a focus ring', async () => {
  const css = await Bun.file(new URL('./disclosure-trigger.css', import.meta.url)).text();

  expect(css).toMatch(
    /@media \(hover: hover\)\s*\{\s*\.cinder-disclosure-trigger:hover \.cinder-disclosure-trigger__label\s*\{[^}]*text-decoration:\s*underline/s,
  );
  expect(css).toMatch(
    /\.cinder-disclosure-trigger:hover \.cinder-disclosure-trigger__chevron\s*\{[^}]*color:\s*var\(--cinder-text-default\)/s,
  );
  expect(css).toMatch(
    /\.cinder-disclosure-trigger:active\s*\{[^}]*color:\s*var\(--cinder-text-muted\)/s,
  );
});
