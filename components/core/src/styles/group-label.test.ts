import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { expect, test } from 'bun:test';

import { expectSharedGroupLabelTypography } from '@lostgradient/component-tooling/test/group-label-typography.test-support.ts';

test('group labels share muted extra-small semibold text and get a hairline through the modifier', async () => {
  const css = await Bun.file(
    new URL(import.meta.resolve('@lostgradient/foundation/components/_group-label.css')),
  ).text();
  expect(Object.fromEntries(declarationsFor(css, '.cinder-group-label'))).toEqual({
    'font-size': 'var(--cinder-text-xs)',
    'font-weight': 'var(--cinder-font-semibold)',
    color: 'var(--cinder-text-muted)',
  });
  expect(Object.fromEntries(declarationsFor(css, '.cinder-group-label--ruled'))).toEqual({
    'border-block-end': 'var(--cinder-border-width) solid var(--cinder-border-muted)',
  });
  const aggregator = await Bun.file(new URL('./components.css', import.meta.url)).text();
  expect(aggregator).toContain("@import '@lostgradient/foundation/components/_group-label.css';");
  const packageStyles = await Bun.file(new URL('./index.css', import.meta.url)).text();
  expect(packageStyles).toContain(
    "@import '@lostgradient/foundation/components/_group-label.css';",
  );
});

test('the shared option-group heading does not set its own typography', async () => {
  const css = await Bun.file(
    new URL(import.meta.resolve('@lostgradient/foundation/components/_option-group.css')),
  ).text();
  expectSharedGroupLabelTypography(css, 'cinder-_option-group__heading');
});
