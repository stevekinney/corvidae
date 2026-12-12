import type { Attachment } from 'svelte/attachments';

/** A focusable element a cut value can hold, such as the link a table cell wraps its text in. */
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]';

type Axis = 'inline' | 'block';

interface Measurement {
  cut: boolean;
  inner: HTMLElement | null;
}

/** What the batch needs to know of one measured element: how to read it, and where to write. */
interface PendingMeasure {
  axis: Axis;
  write: (measurement: Measurement) => void;
}

/**
 * Elements waiting to be measured, and whether a microtask is queued to measure them.
 *
 * Every element is measured in one batch that reads all of them first and writes all their state
 * after: reading `scrollWidth` forces the browser to recalculate style and layout whenever the
 * document changed since the last read, and each write changes it again. A table of a hundred rows
 * that measured each cut cell as it mounted forced a full-document style recalculation per cell;
 * on a page with costly `:has()` rules that held the main thread for close to a minute (COR-2906).
 * The microtask still runs before the browser paints, so the first frame shows the measured state.
 */
const pending = new Map<HTMLElement, PendingMeasure>();
let flushQueued = false;

function readMeasurement(node: HTMLElement, axis: Axis): Measurement {
  return {
    cut:
      axis === 'inline'
        ? node.scrollWidth > node.clientWidth + 1
        : node.scrollHeight > node.clientHeight + 1,
    inner: node.querySelector<HTMLElement>(FOCUSABLE_SELECTOR),
  };
}

function flushMeasurements(): void {
  flushQueued = false;
  const batch = [...pending];
  pending.clear();
  // Reads first, all of them, so the browser lays the document out once for the whole batch.
  const measured = batch
    .filter(([node]) => node.isConnected)
    .map(([node, entry]) => ({ entry, measurement: readMeasurement(node, entry.axis) }));
  for (const { entry, measurement } of measured) entry.write(measurement);
}

function scheduleMeasure(node: HTMLElement, entry: PendingMeasure): void {
  pending.set(node, entry);
  if (flushQueued) return;
  flushQueued = true;
  queueMicrotask(flushMeasurements);
}

/**
 * One ResizeObserver for every cut element: a resize reports all the elements it changed in one
 * callback, so their measurements share one batch instead of one per element.
 */
let sharedResizeObserver: ResizeObserver | undefined;
const resizeEntries = new Map<Element, { node: HTMLElement; entry: PendingMeasure }>();

function observeResize(node: HTMLElement, entry: PendingMeasure): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  sharedResizeObserver ??= new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const observed = resizeEntries.get(target);
      if (observed !== undefined) scheduleMeasure(observed.node, observed.entry);
    }
  });
  resizeEntries.set(node, { node, entry });
  sharedResizeObserver.observe(node);
  return () => {
    resizeEntries.delete(node);
    sharedResizeObserver?.unobserve(node);
  };
}

/**
 * Tracks whether an element's content is actually cut off, so a value that fits has no tab stop and
 * no tooltip. The element is measured on mount, on every resize and when its content changes, in a
 * batch with every other cut element (see `flushMeasurements`).
 *
 * - `axis: 'inline'` (default) is a one-line ellipsis: cut when `scrollWidth > clientWidth + 1`.
 * - `axis: 'block'` is a line clamp: cut when `scrollHeight > clientHeight + 1`.
 *
 * `trigger` is the element the full-text tooltip anchors to while the value is cut: a focusable
 * element inside the value (a link) when there is one, otherwise the element itself. `tabbable`
 * says whether the element itself should take the tab stop: only when it is cut and holds nothing
 * focusable, so a cut link is one stop, not two.
 */
export function createCutText(axis: Axis = 'inline') {
  let element = $state<HTMLElement | null>(null);
  let cut = $state(false);
  let inner = $state<HTMLElement | null>(null);

  const attach: Attachment<HTMLElement> = (node) => {
    element = node;
    const entry: PendingMeasure = {
      axis,
      write: (measurement) => {
        if (element !== node) return;
        cut = measurement.cut;
        inner = measurement.inner;
      },
    };
    scheduleMeasure(node, entry);
    const mutations = new MutationObserver(() => scheduleMeasure(node, entry));
    mutations.observe(node, { childList: true, characterData: true, subtree: true });
    const stopResizes = observeResize(node, entry);
    return () => {
      mutations.disconnect();
      stopResizes();
      pending.delete(node);
      if (element === node) {
        element = null;
        inner = null;
        cut = false;
      }
    };
  };

  return {
    attach,
    get element() {
      return element;
    },
    get cut() {
      return cut;
    },
    get inner() {
      return inner;
    },
    get trigger() {
      return inner ?? element;
    },
    get tabbable() {
      return cut && inner === null;
    },
  };
}
