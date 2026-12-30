/**
 * A Codex question about a file change that moves a file says where the file goes, on the reviews
 * page and in a chat, also when the patch itself is cut.
 */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, expect, test } from 'bun:test';

import { humanWaitFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import CodexChatApproval from '~/src/routes/chat/codex-chat-approval.svelte';
import CodexFileChangePreview from './codex-file-change-preview.svelte';
import { reviewTitle } from './review-items.ts';

afterEach(cleanup);

const move = { path: '/work/notes.md', movePath: '/elsewhere/notes.md', diff: '@@ -1 +1 @@\n-a…' };
const other = { path: '/work/other.md', diff: '@@ -1 +1 @@\n-a\n+b' };

const review = (changes: (typeof move | typeof other)[]) =>
  humanWaitFixture({
    child: {
      childRunId: 'worker',
      protocol: 'codex',
      action: 'file-change',
      cwd: '/work',
      fileCount: changes.length,
      changes,
    },
  });

const textOf = (element: Element) => element.textContent?.replaceAll(/\s+/g, ' ') ?? '';

test('the question names both ends of a move, and one path for any other change', () => {
  expect(reviewTitle(review([move]))).toBe('Move /work/notes.md to /elsewhere/notes.md?');
  expect(reviewTitle(review([other]))).toBe('Change /work/other.md?');
});

test('a chat names both ends of a move of one file, and of one file among several', () => {
  const props = { agent: 'Codex', decide: async () => {} };
  const one = render(CodexChatApproval, { ...props, review: review([move]) });
  const facts = one.container.querySelector('dl');
  expect(facts && textOf(facts)).toMatch(/File \/work\/notes\.md.*Moves to \/elsewhere\/notes\.md/);
  cleanup();

  const several = render(CodexChatApproval, { ...props, review: review([other, move]) });
  expect(textOf(several.container)).toContain('/work/notes.md moves to /elsewhere/notes.md');
});

test('the reviews page names both ends beside the patch', () => {
  const { container } = render(CodexFileChangePreview, { changes: [move, other], fileCount: 2 });
  const [first, second] = [...container.querySelectorAll('p')].map(textOf);
  expect(first).toContain('/work/notes.md moves to /elsewhere/notes.md');
  expect(second).not.toContain('moves to');
});
