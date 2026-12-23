/**
 * In-page reads of the chat list's edges, kept out of the specifications: each answers in one
 * evaluation, so every box it compares comes from one layout (COR-2459).
 */
import type { Locator, Page } from '@playwright/test';

/**
 * Whether the row times, the day headings' trailing labels and, when a chat is archived, the
 * Archived chats chevron end on one edge. `'shared'`, or the edges that disagree, so a failing poll
 * names them. `tolerance` is the pixels one edge may differ (a glyph's box ends before a letter).
 */
export async function trailingEdgesShared(page: Page, tolerance = 1): Promise<string> {
  return page.evaluate((allowed) => {
    const right = (element: Element | null): number => {
      if (element === null) return Number.NaN;
      const range = document.createRange();
      range.selectNodeContents(element);
      let edge = Math.max(...[...range.getClientRects()].map((rect) => rect.right));
      // Text a box clips is seen only inside that box: a time in a row too narrow for it ends at
      // its cell's edge, not where its clipped letters would.
      for (let parent: Element | null = element; parent !== null; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowX !== 'visible') {
          edge = Math.min(edge, parent.getBoundingClientRect().right);
        }
      }
      return edge;
    };
    const pane = document.querySelector('.cinder-list-detail__list');
    if (pane === null) return 'no list';
    const chevron = right(
      pane.querySelector(
        '.cinder-chat-conversation-list__entry .cinder-stacked-list-item__trailing',
      ),
    );
    // A row's times end at most where its own padding box ends (the row's right edge less its
    // padding). In a list too narrow for the row's fixed columns (about 200px) a time overflows
    // that by a few pixels on main too; that overflow is the row's own limit, not an edge the
    // heading's label is to follow.
    const timeEdge = (time: Element): number => {
      const row = time.closest('[data-chat]');
      if (row === null) return right(time);
      const padding = Number.parseFloat(getComputedStyle(row).paddingInlineEnd) || 0;
      return Math.min(right(time), row.getBoundingClientRect().right - padding);
    };
    const edges = [
      ...[...pane.querySelectorAll('[data-chat] time')].map(timeEdge),
      ...[...pane.querySelectorAll('.cinder-data-list-group__detail')].map(right),
      // The Archived chats row is there only while a chat is archived.
      ...(Number.isNaN(chevron) ? [] : [chevron]),
    ];
    const first = edges[0];
    return first !== undefined && edges.every((edge) => Math.abs(edge - first) <= allowed)
      ? 'shared'
      : edges.join(',');
  }, tolerance);
}

/**
 * Scrolls every scrolling ancestor of `last` to its end and says whether `last` is then whole
 * inside the window and inside each box that clips it.
 */
export async function scrolledIntoWhole(last: Locator): Promise<boolean> {
  return last.evaluate((element) => {
    let whole = true;
    const inside = (clip: { top: number; bottom: number }): boolean => {
      const box = element.getBoundingClientRect();
      return box.top >= clip.top - 0.5 && box.bottom <= clip.bottom + 0.5;
    };
    whole = inside({ top: 0, bottom: innerHeight });
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
      const overflow = getComputedStyle(parent).overflowY;
      if (overflow !== 'auto' && overflow !== 'scroll') continue;
      if (parent.scrollHeight > parent.clientHeight) parent.scrollTop = parent.scrollHeight;
      whole = whole && inside(parent.getBoundingClientRect());
    }
    return whole;
  });
}

/** Compare the message and the usable chat pane in one layout, excluding the scrollbar gutter. */
export function chatCentreOffset(part: Locator): Promise<number> {
  return part.evaluate((element) => {
    const body = element.closest('.cinder-list-detail__detail-body');
    if (!body) throw new Error('Missing the scrollable chat pane');
    const paneCentre = body.getBoundingClientRect().left + body.clientLeft + body.clientWidth / 2;
    const box = element.getBoundingClientRect();
    return Math.abs(paneCentre - (box.x + box.width / 2));
  });
}
