/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

setupHappyDom();

const [{ cleanup, render }, { default: MarkdownEditor }, { default: ReviewEditor }] =
  await Promise.all([
    import('@testing-library/svelte'),
    import('./markdown-editor/markdown-editor.svelte'),
    import('./review-editor/review-editor.svelte'),
  ]);

afterEach(() => cleanup());

const value = '# Release notes\n\n## Release notes\n\n## Release notes-#2';

async function expectDistinctHeadingIds(containers: HTMLElement[]): Promise<void> {
  const headingsIn = (container: HTMLElement) =>
    container.querySelectorAll('.ProseMirror :is(h1, h2)');
  await waitUntil(() => containers.every((container) => headingsIn(container).length === 3), {
    message: 'both editors render all three headings',
  });
  const ids = containers.flatMap((container) =>
    Array.from(headingsIn(container), (element) => element.id),
  );
  expect(ids.every(Boolean)).toBe(true);
  expect(new Set(ids).size).toBe(6);
}

test('MarkdownEditor namespaces headings when two editors share Markdown', async () => {
  const containers = ['first', 'second'].map(
    (id) => render(MarkdownEditor, { props: { id, value } }).container,
  );
  await expectDistinctHeadingIds(containers);
});

test('ReviewEditor namespaces headings when two editors share Markdown', async () => {
  const containers = ['first', 'second'].map(
    (id) => render(ReviewEditor, { props: { id, value, currentUserId: 'reviewer' } }).container,
  );
  await expectDistinctHeadingIds(containers);
});
