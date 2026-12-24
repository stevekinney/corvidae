import { describe, expect, test } from 'bun:test';
import { firstClass } from './cinder-release-stylesheet-class.ts';

const layered = (rules: string) =>
  `@layer cinder.tokens, cinder.components;\n@layer cinder.components {\n${rules}\n}`;

describe('firstClass', () => {
  test('prefers a cinder- class', () => {
    expect(firstClass(layered('.dark .cinder-button {}'))).toBe('cinder-button');
  });

  test('takes an unprefixed class where the stylesheet names no cinder- class', () => {
    expect(firstClass(layered('/* .note */\n.diff-review { margin: 0.5rem; }'))).toBe(
      'diff-review',
    );
  });

  test('finds nothing outside the components layer', () => {
    expect(firstClass('.diff-review {}')).toBeUndefined();
    expect(firstClass(layered('p { margin: 0.5rem; }'))).toBeUndefined();
  });
});
