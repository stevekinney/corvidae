/**
 * What a change did, shown in the preview frame. Around an apply, the frame reads a set of
 * computed styles from every element in the stage, applies the new variables, reads them again,
 * and outlines each element whose own look changed, for a moment. The builder is told how many
 * places changed, so it can say so, or say that the change does not show in this view.
 *
 * An inherited change (text color, font) is counted once, at the highest element it changed: a
 * paragraph whose color changed is one place, not one per word inside it. Finish CSS transitions
 * before reading styles, since a transition would report the old value at its start.
 *
 * The outlines use fixed colors, not theme tokens: a change to the tokens must never hide the
 * marks that point at it.
 */

const COLOR = [
  'color',
  'background-color',
  'background-image',
  'border-top-color',
  'box-shadow',
  'outline-color',
  'fill',
  'stroke',
] as const;

const RADIUS = [
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
] as const;

const COMPARED = [
  ...COLOR,
  ...RADIUS,
  'border-top-width',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'padding-top',
  'padding-left',
  'row-gap',
  'column-gap',
  // Not `height`: a spacing change moves every ancestor's height, and each would count.
  'min-height',
  'transition-duration',
  'transition-timing-function',
  'opacity',
] as const;

/** Properties a child inherits: a change to them is counted at the top of the run only. */
const INHERITED = new Set<string>([
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'fill',
  'stroke',
]);

const MARKS_ATTRIBUTE = 'data-theme-preview-marks';
/** At most this many outlines are drawn; the count still includes every place. */
const MAXIMUM_MARKS = 80;
/** How long the outlines, and the builder's note that names them, stay. */
export const MARK_MILLISECONDS = 4000;

type Snapshot = Map<Element, readonly string[]>;

/** Smaller than this in either direction, a box is a visually hidden one, not a place to see. */
const SMALLEST_SHOWN = 2;

/**
 * The part of an element's box a person can see, or null when none of it shows: hidden by
 * `visibility` or opacity, or clipped away by an ancestor, as visually hidden text and an
 * overflow menu's measuring copies are. Those once drew outlines over empty space, and were
 * counted as places that changed (UX audit A6).
 */
function shownBox(element: Element): DOMRect | null {
  const view = element.ownerDocument.defaultView;
  if (view === null) return null;
  if (
    typeof element.checkVisibility === 'function' &&
    !element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  ) {
    return null;
  }
  if (view.getComputedStyle(element).visibility !== 'visible') return null;
  const box = element.getBoundingClientRect();
  let left = box.left;
  let top = box.top;
  let right = box.right;
  let bottom = box.bottom;
  const root = element.ownerDocument.documentElement;
  for (
    let ancestor = element.parentElement;
    ancestor !== null && ancestor !== root;
    ancestor = ancestor.parentElement
  ) {
    const style = view.getComputedStyle(ancestor);
    const clips =
      style.overflowX !== 'visible' || style.overflowY !== 'visible' || style.clipPath !== 'none';
    if (!clips) continue;
    const limit = ancestor.getBoundingClientRect();
    left = Math.max(left, limit.left);
    top = Math.max(top, limit.top);
    right = Math.min(right, limit.right);
    bottom = Math.min(bottom, limit.bottom);
  }
  return right - left < SMALLEST_SHOWN || bottom - top < SMALLEST_SHOWN
    ? null
    : new view.DOMRect(left, top, right - left, bottom - top);
}

function hasAncestorIn(element: Element, set: ReadonlyMap<Element, unknown>): boolean {
  for (let ancestor = element.parentElement; ancestor !== null; ancestor = ancestor.parentElement) {
    if (set.has(ancestor)) return true;
  }
  return false;
}

function measured(root: Element): Element[] {
  return [root, ...root.querySelectorAll('*')].filter(
    (element) => !element.closest(`[${MARKS_ATTRIBUTE}]`) && element.getClientRects().length > 0,
  );
}

function read(elements: readonly Element[], fields: readonly string[]): Snapshot {
  const view = elements[0]?.ownerDocument.defaultView;
  const snapshot: Snapshot = new Map();
  if (view == null) return snapshot;
  for (const element of elements) {
    const style = view.getComputedStyle(element);
    snapshot.set(
      element,
      fields.map((name) => style.getPropertyValue(name)),
    );
  }
  return snapshot;
}

const TEXT = new Set<string>([
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
]);
const SHAPES = 'path, circle, ellipse, rect, line, polyline, polygon, text, tspan, use';

/**
 * Whether an element draws anything with a property. Every element has a computed text color,
 * and a border and an outline color that follow it, so a new text color once outlined each box
 * around the text, and the chart's dots, which had not changed at all.
 */
function draws(element: Element, name: string, style: CSSStyleDeclaration): boolean {
  if (TEXT.has(name)) {
    if (element.matches('input, textarea, select')) return true;
    return [...element.childNodes].some(
      (node) => node.nodeType === 3 && (node.textContent ?? '').trim() !== '',
    );
  }
  if (name === 'fill') return element.matches(SHAPES) && style.fill !== 'none';
  if (name === 'stroke') return element.matches(SHAPES) && style.stroke !== 'none';
  if (name === 'border-top-color') return Number.parseFloat(style.borderTopWidth) > 0;
  if (name === 'outline-color') return style.outlineStyle !== 'none';
  return true;
}

/** The elements whose own look differs between two snapshots, inherited runs counted once. */
function changedBetween(before: Snapshot, after: Snapshot, fields: readonly string[]): Element[] {
  const changed: Element[] = [];
  for (const [element, next] of after) {
    const previous = before.get(element);
    if (previous === undefined) continue;
    const parentNext =
      element.parentElement === null ? undefined : after.get(element.parentElement);
    const parentPrevious =
      element.parentElement === null ? undefined : before.get(element.parentElement);
    const view = element.ownerDocument.defaultView;
    if (view === null) continue;
    const parent = element.parentElement;
    const differs = fields.some((name, index) => {
      if (previous[index] === next[index]) return false;
      if (!draws(element, name, view.getComputedStyle(element))) return false;
      if (
        !INHERITED.has(name) ||
        parent === null ||
        parentNext === undefined ||
        parentPrevious === undefined
      ) {
        return true;
      }
      // The parent changed the same way and shows it: the change arrived by inheritance, so it
      // is the parent's place, not this element's.
      return !(
        parentPrevious[index] !== parentNext[index] &&
        parentNext[index] === next[index] &&
        draws(parent, name, view.getComputedStyle(parent))
      );
    });
    if (differs) changed.push(element);
  }
  return changed;
}

// Reading animations flushes the pending style change. Settle only CSS transitions so
// other animations keep running and the browser need not restyle every node twice
// to add and remove a universal transition override.
function settleTransitions(document: Document): void {
  const view = document.defaultView;
  if (!view?.CSSTransition) return;
  for (const animation of document.getAnimations()) {
    if (animation instanceof view.CSSTransition) animation.cancel();
  }
}

/** Run `apply` and return the elements under `root` whose settled look changed. */
export function measureChange(
  root: Element,
  apply: () => void,
  change: 'color' | 'radius' | 'all',
): Element[] {
  const document = root.ownerDocument;
  const fields = change === 'color' ? COLOR : change === 'radius' ? RADIUS : COMPARED;
  settleTransitions(document);
  // Applying theme variables is synchronous and does not replace any nodes. Only
  // elements with an original box can change, and shownBox checks the result.
  const elements = measured(root);
  const before = read(elements, fields);
  apply();
  settleTransitions(document);
  const after = read(elements, fields);
  return changedBetween(before, after, fields);
}

/** Outlines over changed elements, drawn in the frame's own document and gone after a moment. */
export class ChangeMarks {
  readonly #document: Document;
  #layer: HTMLElement | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(document: Document) {
    this.#document = document;
  }

  clear(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#layer?.remove();
    this.#layer = null;
  }

  /** Measure each change once, counting every visible place even when the drawing limit is reached. */
  show(elements: readonly Element[], reducedMotion: boolean): Element[] {
    this.clear();
    const view = this.#document.defaultView;
    if (view === null) return [];
    const shown = new Map<Element, DOMRect>();
    for (const element of elements) {
      const box = shownBox(element);
      if (box !== null) shown.set(element, box);
    }
    // A changed part inside another changed part is one place: the outer outline covers it.
    const visible = [...shown.keys()].filter((element) => !hasAncestorIn(element, shown));
    const boxes = visible.slice(0, MAXIMUM_MARKS).map((element) => shown.get(element)!);
    if (visible.length === 0) return visible;
    const layer = this.#document.createElement('div');
    layer.setAttribute(MARKS_ATTRIBUTE, '');
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {
      position: 'absolute',
      inset: '0 auto auto 0',
      width: '0',
      height: '0',
      pointerEvents: 'none',
      zIndex: '2147483647',
    });
    for (const box of boxes) {
      const mark = this.#document.createElement('div');
      Object.assign(mark.style, {
        position: 'absolute',
        left: `${box.left + view.scrollX - 2}px`,
        top: `${box.top + view.scrollY - 2}px`,
        width: `${box.width + 4}px`,
        height: `${box.height + 4}px`,
        boxSizing: 'border-box',
        border: '2px solid #ff1f8f',
        borderRadius: '4px',
        // A dark ring parts the pink from a pink or red surface; a white one would glow in dark mode.
        boxShadow: '0 0 0 2px oklch(0% 0 0 / 0.45)',
      });
      layer.append(mark);
    }
    // Every outline fades on the same schedule.
    if (!reducedMotion) {
      layer.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], {
        duration: MARK_MILLISECONDS,
        fill: 'forwards',
      });
    }
    this.#document.body.append(layer);
    this.#layer = layer;
    // Nothing that changed is on screen: bring the first place into view.
    const inView = boxes.some((box) => box.bottom > 0 && box.top < view.innerHeight);
    if (!inView) {
      visible[0]?.scrollIntoView({
        block: 'center',
        behavior: reducedMotion ? 'instant' : 'smooth',
      });
    }
    this.#timer = setTimeout(() => this.clear(), MARK_MILLISECONDS);
    return visible;
  }
}
