/**
 * Round two of the design audit: the built-in card's priority badge ended a grip-width short of
 * the card's inner edge because the grip had its own grid column. Asserted against the stylesheet,
 * since layout is not computed.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./kanban-board.css', import.meta.url);

describe('KanbanBoard built-in card layout', () => {
  test('the body spans the card and the grip overlays the first row', () => {
    const body = declarationsFor(
      stylesheet,
      ".cinder-kanban-board__card-content[data-cinder-layout='built-in']",
    );
    expect(body.get('grid-column')).toBe('1 / -1');
    expect(body.get('grid-row')).toBe('1');
    const grip = declarationsFor(
      stylesheet,
      ".cinder-kanban-board__card:has(> .cinder-kanban-board__card-content[data-cinder-layout='built-in']) > .cinder-sortable-handle",
    );
    expect(grip.get('grid-column')).toBe('2');
    expect(grip.get('grid-row')).toBe('1');
  });

  test('only the title leaves room for the grip', () => {
    const title = declarationsFor(
      stylesheet,
      ".cinder-kanban-board__card-content[data-cinder-layout='built-in'] > .cinder-kanban-board__card-title",
    );
    expect(title.get('padding-inline-end')).toContain('--cinder-space-6');
  });
});

describe('KanbanBoard collapsed column', () => {
  test('a collapsed column shrinks to its header and gives its width back to the board', () => {
    const open = declarationsFor(stylesheet, '.cinder-kanban-board__column');
    expect(open.get('flex')).toContain('min(var(--cinder-kanban-column-width), 75cqi)');
    const collapsed = declarationsFor(
      stylesheet,
      '.cinder-kanban-board__column:not([data-cinder-expanded])',
    );
    expect(collapsed.get('flex')).toBe('0 0 auto');
    expect(collapsed.get('inline-size')).toBe('14rem');
  });
});
