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
      return Math.max(...[...range.getClientRects()].map((rect) => rect.right));
    };
    const pane = document.querySelector('.cinder-list-detail__list');
    if (pane === null) return 'no list';
    const chevron = right(
      pane.querySelector('.ib-chats__archived-entry .cinder-stacked-list-item__trailing'),
    );
    const edges = [
      ...[...pane.querySelectorAll('[data-chat] time')].map(right),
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
