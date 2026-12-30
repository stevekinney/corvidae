import type { SpeedDialDirection } from './speed-dial.types.ts';

type Size = { width: number; height: number };

const OPPOSITE = { left: 'right', right: 'left' } as const;

/**
 * Where a dial asked to fan sideways goes. A row and a column are different shapes, so each side is
 * judged with the shape the actions would take there, and the choice is made once: choosing again
 * after the shape changed is what made a dial move for as long as it was open.
 *
 * The side asked for, then the opposite one, then below, then above. When the actions fit nowhere,
 * the side that holds the most of them.
 */
export function chooseSidewaysDirection(
  requested: 'left' | 'right',
  sizeAs: (direction: SpeedDialDirection) => Size,
  room: Record<SpeedDialDirection, number>,
): SpeedDialDirection {
  let best: { direction: SpeedDialDirection; share: number } = { direction: requested, share: 0 };
  for (const direction of [requested, OPPOSITE[requested], 'down', 'up'] as const) {
    const size = sizeAs(direction);
    const needed = direction === 'left' || direction === 'right' ? size.width : size.height;
    if (needed <= room[direction]) return direction;
    const share = needed > 0 ? room[direction] / needed : 0;
    if (share > best.share) best = { direction, share };
  }
  return best.direction;
}
