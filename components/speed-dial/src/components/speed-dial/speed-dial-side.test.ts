import { describe, expect, test } from 'bun:test';
import { chooseSidewaysDirection } from './speed-dial-side.ts';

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
    expect(chooseSidewaysDirection('left', sizeAs, room)).toBe(direction);
  });
});
