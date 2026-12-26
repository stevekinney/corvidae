/**
 * Where a long list of steps is scrolled to when a step opens itself. The open step is in view, and
 * so is the last one that failed before it. When the list is too short to hold both, the failure
 * wins: the open step is already beside the list, and nothing else would say that a step failed. An
 * open try brings the heading its step's tries are under, when the list has room for it too.
 */

/** Where a row's box is, measured from the top of the list's content. */
export interface RowEdges {
  readonly top: number;
  readonly bottom: number;
}

export interface OpeningScroll {
  /** How far down the list is scrolled. */
  readonly top: number;
  /** The empty room the list needs after its last row to scroll that far. */
  readonly room: number;
}

/**
 * How much of the list shows above its first whole row: the space around a row's words. The row
 * before is out of sight, and the fade under the list's heading does not reach the first row's name.
 */
const LEAD = 10;

/**
 * `failed`, `open` and `heading` (the first row under the open row's heading) are positions in `rows`;
 * `height` is how much of the list shows at once.
 */
export function openingScroll(
  rows: readonly RowEdges[],
  height: number,
  open: number,
  failed: number | undefined,
  heading = open,
): OpeningScroll {
  const opened = rows[open];
  const end = rows.at(-1)?.bottom ?? 0;
  if (opened === undefined || opened.bottom <= height) return { top: 0, room: 0 };
  const failure = failed === undefined || failed > open ? undefined : rows[failed];
  const nearer = failure ?? opened;
  const headed = rows[heading] ?? opened;
  const first =
    headed.top < nearer.top && opened.bottom - headed.top + LEAD <= height ? headed : nearer;
  const both = opened.bottom - first.top + LEAD <= height;
  if (!both) return at(first.top - LEAD, height, end);
  // Every place that starts on a whole row and shows both; the one nearest to centring them.
  const centred = Math.min((first.top + opened.bottom - height) / 2, end - height);
  const places = rows
    .map((row) => row.top - LEAD)
    .filter((top) => top <= first.top - LEAD && top + height >= opened.bottom);
  const nearest = places.reduce(
    (best, top) => (Math.abs(top - centred) < Math.abs(best - centred) ? top : best),
    first.top - LEAD,
  );
  return at(nearest, height, end);
}

function at(top: number, height: number, end: number): OpeningScroll {
  // Rows are not whole pixels tall, and a browser can round a scroll down, onto the row before.
  const from = Math.max(0, Math.ceil(top));
  return { top: from, room: Math.max(0, from + height - end) };
}
