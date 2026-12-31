import type { SpeedDialDirection } from './speed-dial.types.ts';

type Size = { width: number; height: number };

/** The side asked for, then the opposite one. A sideways dial may also go below, then above. */
const ORDER: Record<SpeedDialDirection, readonly SpeedDialDirection[]> = {
  up: ['up', 'down'],
  down: ['down', 'up'],
  left: ['left', 'right', 'down', 'up'],
  right: ['right', 'left', 'down', 'up'],
};

/**
 * Which side of its trigger a dial goes on. A row and a column are different shapes, so each side is
 * judged with the shape the actions would take there, at its full size: judging the shape a side had
 * already been cut down to is what made a dial move for as long as it was open.
 *
 * The first side in order that holds the actions. When none does, the side that holds the most of
 * them.
 */
export function chooseSpeedDialDirection(
  requested: SpeedDialDirection,
  sizeAs: (direction: SpeedDialDirection) => Size,
  room: Record<SpeedDialDirection, number>,
): SpeedDialDirection {
  let best: { direction: SpeedDialDirection; share: number } = { direction: requested, share: 0 };
  for (const direction of ORDER[requested]) {
    const size = sizeAs(direction);
    const needed = direction === 'left' || direction === 'right' ? size.width : size.height;
    if (needed <= room[direction]) return direction;
    const share = needed > 0 ? room[direction] / needed : 0;
    if (share > best.share) best = { direction, share };
  }
  return best.direction;
}
