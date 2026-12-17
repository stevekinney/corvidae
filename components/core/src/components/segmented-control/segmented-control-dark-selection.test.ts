/// <reference lib="dom" />
/**
 * Loupe audit round four: in dark the raised pill sat about 1.06:1 from the inset track, so a
 * hairline ring alone marked the chosen option, and a disabled option was only dimmer text with no
 * way to learn why. The pill lifts the raised surface toward white, and a segment can carry a reason.
 * happy-dom has no layout engine, so the stylesheet is pinned.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render, screen } = await import('@testing-library/svelte');
const { default: Fixture } = await import('../../test/fixtures/segmented-control-fixture.svelte');

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

describe('SegmentedControl selected pill in dark', () => {
  test('the pill is the raised surface lifted toward white, which light already is', () => {
    expect(css).toContain(
      '--_cinder-segmented-control-pill: color-mix(in oklch, var(--cinder-surface-raised), white 13%);',
    );
  });

  test('a current and a pressed segment take the same pill', () => {
    for (const selector of [
      '.cinder-segmented-control-option[data-cinder-current]',
      '.cinder-segmented-control-option[data-cinder-pressed]',
    ]) {
      expect(declarationsFor(css, selector).get('background')).toBe(
        'var(--_cinder-segmented-control-pill)',
      );
    }
  });
});

describe('Segment disabledReason', () => {
  const options = [
    { value: 'source', label: 'Source' },
    { value: 'diff', label: 'Diff', disabled: true, disabledReason: 'Needs a saved draft' },
    { value: 'live', label: 'Live', disabledReason: 'Never shown while enabled' },
  ];

  test('a disabled segment carries its reason as its description', () => {
    render(Fixture, { props: { id: 'reason', value: 'source', label: 'View', options } });
    expect(screen.getByRole('radio', { name: 'Diff' }).getAttribute('title')).toBe(
      'Needs a saved draft',
    );
  });

  test('an enabled segment ignores the reason', () => {
    render(Fixture, { props: { id: 'reason-live', value: 'source', label: 'View', options } });
    expect(screen.getByRole('radio', { name: 'Live' }).hasAttribute('title')).toBe(false);
  });
});
