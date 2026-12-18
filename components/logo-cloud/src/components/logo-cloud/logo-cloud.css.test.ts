/**
 * Round two of the design audit: in the grid layouts the bordered tile looked like the control but
 * the link, and so its hit target and focus ring, was only the wordmark inside it. Asserted against
 * the stylesheet, since layout is not computed.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./logo-cloud.css', import.meta.url);
const tiled = ":is([data-cinder-layout='grid'], [data-cinder-layout='split'])";

describe('LogoCloud linked tiles', () => {
  test('the tile’s padding moves onto the link, so the link fills the tile', () => {
    const item = declarationsFor(
      stylesheet,
      `.cinder-logo-cloud${tiled} .cinder-logo-cloud__item:has(> .cinder-logo-cloud__link)`,
    );
    expect(item.get('padding')).toBe('0');
    const link = declarationsFor(stylesheet, `.cinder-logo-cloud${tiled} .cinder-logo-cloud__link`);
    expect(link.get('align-self')).toBe('stretch');
    expect(link.get('padding')).toBe('var(--cinder-space-8) var(--cinder-space-4)');
    expect(link.get('border-radius')).toBe('var(--cinder-radius-lg)');
  });
});
