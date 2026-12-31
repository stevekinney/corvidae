import { chooseSpeedDialDirection } from './speed-dial-side.ts';
import type { SpeedDialDirection } from './speed-dial.types.ts';

/** The room the positioner keeps between the actions and the edge of what holds them. */
const EDGE = 8;
const ROOM_BLOCK = '--_cinder-speed-dial-room-block';
const ROOM_INLINE = '--_cinder-speed-dial-room-inline';

type Bounds = { left: number; top: number; right: number; bottom: number };

/** The screen, cut down to a dialog or other layer that clips what is inside it. */
function visibleBounds(layer: HTMLElement | null): Bounds {
  const { clientWidth, clientHeight } = document.documentElement;
  const screen = { left: 0, top: 0, right: clientWidth, bottom: clientHeight };
  if (!layer || layer === document.body || getComputedStyle(layer).overflow === 'visible') {
    return screen;
  }
  const box = layer.getBoundingClientRect();
  return {
    left: Math.max(screen.left, box.left),
    top: Math.max(screen.top, box.top),
    right: Math.min(screen.right, box.right),
    bottom: Math.min(screen.bottom, box.bottom),
  };
}

/**
 * Reads the panel as it would be drawn on a side with all the room it wants, and leaves it as it
 * was, scrolled where it was. The caps come off for the reading, so the answer never depends on the
 * cap chosen from it.
 */
function measureUncapped<Result>(panel: HTMLElement, read: () => Result): Result {
  const { cssText } = panel.style;
  const { scrollTop, scrollLeft } = panel;
  const drawnAs = panel.getAttribute('data-cinder-direction');
  panel.style.removeProperty(ROOM_BLOCK);
  panel.style.removeProperty(ROOM_INLINE);
  // At the origin, where no screen edge squeezes it.
  Object.assign(panel.style, { position: 'fixed', left: '0px', top: '0px' });
  const result = read();
  panel.style.cssText = cssText;
  if (drawnAs !== null) panel.setAttribute('data-cinder-direction', drawnAs);
  panel.scrollTop = scrollTop;
  panel.scrollLeft = scrollLeft;
  return result;
}

/** The room one action and the panel's padding take, along the axis the side scrolls. */
function oneAction(panel: HTMLElement, sideways: boolean): number {
  const sizes = Array.from(
    panel.querySelectorAll<HTMLElement>('.cinder-speed-dial-action'),
    (action) => (sideways ? action.offsetWidth : action.offsetHeight),
  );
  const style = getComputedStyle(panel);
  const padding = sideways
    ? Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
    : Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  return Math.max(0, ...sizes) + (padding || 0);
}

/**
 * The side of the trigger the actions go on, and the style that keeps them to the room there, so
 * that a list longer than its side scrolls. `held` keeps a side already chosen.
 */
export function fitSpeedDial(options: {
  panel: HTMLElement;
  trigger: HTMLElement;
  layer: HTMLElement | null;
  requested: SpeedDialDirection;
  held: SpeedDialDirection | null;
  offset: number;
}): { direction: SpeedDialDirection; style: string } {
  const { panel, trigger, layer, requested, held, offset } = options;
  const around = trigger.getBoundingClientRect();
  const bounds = visibleBounds(layer);
  const spent = offset + EDGE;
  const room: Record<SpeedDialDirection, number> = {
    left: around.left - bounds.left - spent,
    right: bounds.right - around.right - spent,
    up: around.top - bounds.top - spent,
    down: bounds.bottom - around.bottom - spent,
  };
  const direction =
    held ??
    measureUncapped(panel, () =>
      chooseSpeedDialDirection(
        requested,
        (side) => {
          panel.setAttribute('data-cinder-direction', side);
          return { width: panel.offsetWidth, height: panel.offsetHeight };
        },
        room,
      ),
    );
  const sideways = direction === 'left' || direction === 'right';
  // Never less than one action, where neither side holds that much.
  const cap = Math.max(room[direction], oneAction(panel, sideways));
  return { direction, style: `${sideways ? ROOM_INLINE : ROOM_BLOCK}: ${cap}px;` };
}
