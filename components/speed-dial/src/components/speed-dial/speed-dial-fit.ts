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
 * Scrolls the list for a wheel turned over one of its actions, for WebKit, which does not scroll a
 * list that takes no press itself, as this one does not. A turn along an axis the list does not
 * overflow is not cancelled, and the stylesheet keeps the list from containing it, so it reaches
 * the page.
 */
export function scrollByWheel(panel: HTMLElement, event: WheelEvent): void {
  if (event.defaultPrevented || event.ctrlKey) return;
  // Lines and pages, where an engine counts in them.
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? panel.clientHeight : 1;
  // With Shift a plain wheel moves sideways, where the engine has not already turned it.
  const turned = event.shiftKey && event.deltaX === 0;
  const across = turned ? event.deltaY : event.deltaX;
  const along = turned ? 0 : event.deltaY;
  const left = panel.scrollWidth > panel.clientWidth ? across * unit : 0;
  const top = panel.scrollHeight > panel.clientHeight ? along * unit : 0;
  if (left === 0 && top === 0) return;
  event.preventDefault();
  panel.scrollBy({ left, top, behavior: 'instant' });
}

/** How far to scroll so that `low` to `high` is between `min` and `max`, its start first. */
function past(low: number, high: number, min: number, max: number): number {
  if (low < min) return low - min;
  return high > max ? Math.min(high - max, low - min) : 0;
}

/** A computed `scroll-padding` in pixels, the smallest of a `min()` such as `min(36px, 25%)`. */
function clearance(value: string, size: number): number {
  const lengths = Array.from(value.matchAll(/([\d.]+)(px|%)/gu), ([, amount, unit]) =>
    unit === '%' ? (Number(amount) / 100) * size : Number(amount),
  );
  return lengths.length > 0 ? Math.min(...lengths) : 0;
}

/**
 * Brings a focused action's label into view with its circle: the engine scrolls to the button alone,
 * which in a row leaves the label beside it cut off. It stands clear of the fade, whose size is the
 * list's `scroll-padding`, as far as the list has room around it. Only for focus moved by the
 * keyboard, since a press that scrolled the list would slide the action out from under the pointer.
 */
export function revealAction(panel: HTMLElement, focused: EventTarget | null): void {
  if (!(focused instanceof HTMLElement) || !panel.contains(focused)) return;
  if (!focused.matches(':focus-visible')) return;
  const action = focused.closest('.cinder-speed-dial-action');
  if (!action) return;
  const box = action.getBoundingClientRect();
  const around = panel.getBoundingClientRect();
  const style = getComputedStyle(panel);
  const inset = (side: string, size: number, taken: number) => {
    const padding = Number.parseFloat(style.getPropertyValue(`padding-${side}`)) || 0;
    const fade = clearance(style.getPropertyValue(`scroll-padding-${side}`), size);
    return Math.max(padding, Math.min(fade, (size - taken) / 2));
  };
  const { width, height } = around;
  panel.scrollBy({
    left: past(
      box.left,
      box.right,
      around.left + inset('left', width, box.width),
      around.right - inset('right', width, box.width),
    ),
    top: past(
      box.top,
      box.bottom,
      around.top + inset('top', height, box.height),
      around.bottom - inset('bottom', height, box.height),
    ),
    behavior: 'instant',
  });
}

const isRow = (side: SpeedDialDirection) => side === 'left' || side === 'right';

/**
 * The side of the trigger the actions go on, and the style that keeps them to the room there, so
 * that a list longer than its side scrolls. This alone picks the side: the positioner is told none.
 *
 * `held` is the side a `left` or `right` dial is on, which it keeps while that is still a row with
 * room for one action, unless the side it would take now shows at least twice as much of the list.
 * Twice, so that no two sides can each be that much better than the other, and it never swaps back.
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
  const spent = offset + EDGE;
  const { direction, floor, room } = measureUncapped(panel, () => {
    // Read with the list out of the layer's own box. In it, a long list gives a dialog scrollbars,
    // which move the trigger, so the room would depend on the side chosen from it.
    const around = trigger.getBoundingClientRect();
    const bounds = visibleBounds(layer);
    const room: Record<SpeedDialDirection, number> = {
      left: around.left - bounds.left - spent,
      right: bounds.right - around.right - spent,
      up: around.top - bounds.top - spent,
      down: bounds.bottom - around.bottom - spent,
    };
    const sizeAs = (side: SpeedDialDirection) => {
      panel.setAttribute('data-cinder-direction', side);
      return { width: panel.offsetWidth, height: panel.offsetHeight };
    };
    const floorOn = (side: SpeedDialDirection) => {
      panel.setAttribute('data-cinder-direction', side);
      return oneAction(panel, isRow(side));
    };
    /** How much of the list a side shows. */
    const shown = (side: SpeedDialDirection) => {
      const size = sizeAs(side);
      const needed = isRow(side) ? size.width : size.height;
      return needed > 0 ? Math.min(1, room[side] / needed) : 1;
    };
    let side = chooseSpeedDialDirection(requested, sizeAs, room);
    if (held !== null && isRow(held) && room[held] >= floorOn(held)) {
      if (shown(side) < 2 * shown(held)) side = held;
    }
    return { direction: side, floor: floorOn(side), room };
  });
  // Never less than one action, where neither side holds that much.
  const cap = Math.max(room[direction], floor);
  return { direction, style: `${isRow(direction) ? ROOM_INLINE : ROOM_BLOCK}: ${cap}px;` };
}
