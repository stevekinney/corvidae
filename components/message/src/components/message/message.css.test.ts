/**
 * Round two of the design audit: assistant bubbles spanned 768px while the system bubble hugged its
 * text, so the roles had different width rules. Asserted against the stylesheet.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./message.css', import.meta.url);

describe('Message width', () => {
  test('every role shares one width rule, and no role overrides it', () => {
    const base = declarationsFor(stylesheet, '.cinder-message');
    expect(base.get('inline-size')).toBe('fit-content');
    expect(base.get('max-inline-size')).toBe('min(48rem, 100%)');
    for (const role of ['user', 'assistant', 'system']) {
      const declarations = declarationsFor(
        stylesheet,
        `.cinder-message[data-cinder-role='${role}']`,
      );
      expect(declarations.has('inline-size')).toBe(false);
      expect(declarations.has('max-inline-size')).toBe(false);
    }
  });
});
