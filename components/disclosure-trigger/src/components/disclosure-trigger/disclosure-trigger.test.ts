import { expect, test } from 'bun:test';
import type { Snippet } from 'svelte';

import type { DisclosureTriggerProps } from './disclosure-trigger.types.ts';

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
    /@media \(hover: hover\)\s*\{[\s\S]*?\.cinder-disclosure-trigger:hover \.cinder-disclosure-trigger__label\s*\{[^}]*text-decoration:\s*underline/s,
  );
  // The painted box takes a hover surface too (Loupe audit round four, 2026-12-17).
  expect(css).toMatch(
    /\.cinder-disclosure-trigger:hover\s*\{[^}]*background:\s*var\(--cinder-surface-hover\)/s,
  );
  expect(css).toMatch(
    /\.cinder-disclosure-trigger:hover \.cinder-disclosure-trigger__chevron\s*\{[^}]*color:\s*var\(--cinder-text-default\)/s,
  );
  expect(css).toMatch(
    /\.cinder-disclosure-trigger:active\s*\{[^}]*color:\s*var\(--cinder-text-muted\)/s,
  );
});

test('the painted box reaches 24px tall: block padding handed back by a negative margin', async () => {
  const css = await Bun.file(new URL('./disclosure-trigger.css', import.meta.url)).text();
  const rule = css.match(/\.cinder-disclosure-trigger \{([^}]*)\}/)?.[1] ?? '';
  expect(rule).toMatch(/padding-block:\s*var\(--cinder-space-1\)/);
  expect(rule).toMatch(/margin-block:\s*calc\(-1 \* var\(--cinder-space-1\)\)/);
  // The hit area is measured against the painted box, not a bare line, so it is not oversized.
  expect(rule).toMatch(/--_cinder-disclosure-hit-block-end:\s*min\(\s*0px,\s*calc\(\(100% - /);
});

test('the focus ring has room around the words: inline padding handed back by a negative margin', async () => {
  const css = await Bun.file(new URL('./disclosure-trigger.css', import.meta.url)).text();
  const rule = css.match(/\.cinder-disclosure-trigger\s*\{([^}]*)\}/s)?.[1] ?? '';

  expect(rule).toMatch(/padding-inline:\s*var\(--cinder-space-1\)/);
  expect(rule).toMatch(/margin-inline:\s*calc\(-1 \* var\(--cinder-space-1\)\)/);
});

// The two forms of the props: these lines fail `typecheck` if a region starts taking what only a
// button has, or the bare button stops needing its open state.
const words = (() => {}) as unknown as Snippet;
const button: DisclosureTriggerProps = { children: words, open: false, controls: 'region' };
const disabledButton: DisclosureTriggerProps = { children: words, open: false, disabled: true };
const disclosure: DisclosureTriggerProps = { children: words, region: words };
const titled: DisclosureTriggerProps = { children: words, region: words, open: true, title: 'x' };
// @ts-expect-error a bare button says whether its region is open
const unstated: DisclosureTriggerProps = { children: words };
// @ts-expect-error a `<details>` names its own region
const controlled: DisclosureTriggerProps = { children: words, region: words, controls: 'x' };
// @ts-expect-error a `<summary>` cannot be disabled
const disabled: DisclosureTriggerProps = { children: words, region: words, disabled: true };
// @ts-expect-error a `<summary>` joins no form
const formed: DisclosureTriggerProps = { children: words, region: words, form: 'x' };
// @ts-expect-error a `<summary>` submits no name
const named: DisclosureTriggerProps = { children: words, region: words, name: 'x' };
// @ts-expect-error a `<summary>` submits no value
const valued: DisclosureTriggerProps = { children: words, region: words, value: 'x' };

test('the props type has a button form and a region form', () => {
  expect([button, disabledButton, disclosure, titled]).toHaveLength(4);
  expect([unstated, controlled, disabled, formed, named, valued]).toHaveLength(6);
});
