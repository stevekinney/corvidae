import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: DiffReviewFileList } = await import('./diff-review-file-list.svelte');

const entry = (fileOccurrence: number, path: string) => ({
  targetId: 'target-1',
  targetLabel: 'Target',
  targetKind: 'source' as const,
  fileOccurrence,
  path,
  changedLineCount: 2,
  commentCount: 0,
  draftCount: 0,
  reviewed: false,
});

describe('the open file is marked in the list', () => {
  test('a selected target with no chosen file marks its first file, the one the diff pane shows', () => {
    const { container } = render(DiffReviewFileList, {
      entries: [entry(0, 'README.md'), entry(1, 'package.json')],
      selectedTargetId: 'target-1',
      selectedFileOccurrence: null,
      onselect: () => {},
      onreviewedchange: () => {},
    });
    const items = [...container.querySelectorAll('li')];
    expect(items.map((item) => item.getAttribute('data-selected'))).toEqual(['true', 'false']);
    expect(container.querySelector('[aria-current="true"]')?.textContent).toContain('README.md');
  });

  test('a chosen file occurrence marks only that file', () => {
    const { container } = render(DiffReviewFileList, {
      entries: [entry(0, 'README.md'), entry(1, 'package.json')],
      selectedTargetId: 'target-1',
      selectedFileOccurrence: 1,
      onselect: () => {},
      onreviewedchange: () => {},
    });
    const items = [...container.querySelectorAll('li')];
    expect(items.map((item) => item.getAttribute('data-selected'))).toEqual(['false', 'true']);
  });
});

describe('the composer', () => {
  test('announces a save and uses the same Cancel variant as the comments list edit form', async () => {
    const source = await Bun.file(new URL('./diff-review.svelte', import.meta.url)).text();
    expect(source).toContain("'Comment saved'");
    expect(source).toMatch(/<Button variant="secondary" size="sm" onclick=\{closeComposer\}>/);
    const item = await Bun.file(
      new URL('../diff-review-comments/diff-review-comment-item.svelte', import.meta.url),
    ).text();
    expect(item).toContain('<Button variant="secondary" size="sm" onclick={cancelEdit}>Cancel');
  });
});
