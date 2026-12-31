import { describe, expect, test } from 'bun:test';
import { chooseSpeedDialDirection } from './speed-dial-side.ts';

const row = { width: 400, height: 60 };
const column = { width: 160, height: 244 };
const sizeAs = (direction: string) =>
  direction === 'left' || direction === 'right' ? row : column;

describe('the side a sideways speed dial takes', () => {
  test.each([
    [{ left: 500, right: 10, up: 300, down: 300 }, 'left'],
    [{ left: 10, right: 500, up: 300, down: 300 }, 'right'],
    [{ left: 10, right: 300, up: 300, down: 300 }, 'down'],
    [{ left: 10, right: 300, up: 300, down: 100 }, 'up'],
    // Nothing fits: the side with room for the largest share of the actions.
    [{ left: 10, right: 300, up: 200, down: 100 }, 'up'],
  ] as const)('with room %o is %s', (room, direction) => {
    expect(chooseSpeedDialDirection('left', sizeAs, room)).toBe(direction);
  });
});

describe('the side an up or down speed dial takes', () => {
  test.each([
    ['up', { left: 900, right: 900, up: 300, down: 900 }, 'up'],
    ['up', { left: 900, right: 900, up: 100, down: 300 }, 'down'],
    ['down', { left: 900, right: 900, up: 300, down: 100 }, 'up'],
    // Neither holds the column: the one with more room, and never a side of it.
    ['up', { left: 900, right: 900, up: 100, down: 200 }, 'down'],
    ['down', { left: 900, right: 900, up: 200, down: 100 }, 'up'],
    // No room measured at all: the side asked for.
    ['down', { left: 0, right: 0, up: -10, down: -10 }, 'down'],
  ] as const)('asked for %s with room %o is %s', (requested, room, direction) => {
    expect(chooseSpeedDialDirection(requested, sizeAs, room)).toBe(direction);
  });
});
