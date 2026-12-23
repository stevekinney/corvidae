import { describe, expect, test } from 'bun:test';

import { firstSentence, refusalMessage } from './theme-token-edit.ts';

describe('a token description shows its first sentence', () => {
  test.each([
    ['The edge of a block. Loupe UI-300 asks for more.', 'The edge of a block.'],
    [
      'An edge (1.5:1 or more. See COR-1.) on a card. A note.',
      'An edge (1.5:1 or more. See COR-1.) on a card.',
    ],
    ['Reads `a. b` when set. Owner decision.', 'Reads `a. b` when set.'],
    ['Scaled by 4.5 on touch. Was 4.', 'Scaled by 4.5 on touch.'],
    ['No full stop', 'No full stop'],
    ['', ''],
  ])('%s', (description, expected) => {
    expect(firstSentence(description)).toBe(expected);
  });
});

test('a refused commit names another token after the reason, never first', () => {
  expect(refusalMessage({ message: 'Too small.', path: 'a.b' }, 'a.b')).toBe('Too small.');
  expect(refusalMessage({ message: 'Too small.' }, 'a.b')).toBe('Too small.');
  expect(refusalMessage({ message: 'Too small.', path: null }, 'a.b')).toBe('Too small.');
  expect(refusalMessage({ message: 'Too small.', path: 'c.d' }, 'a.b')).toBe('Too small. (c.d)');
});
