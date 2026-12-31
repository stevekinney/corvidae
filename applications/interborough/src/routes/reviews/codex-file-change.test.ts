/**
 * A Codex question about a file change that moves a file says where the file goes, on the reviews
 * page and in a chat, also when the patch itself is cut.
 */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, expect, test } from 'bun:test';

import { humanWaitFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import CodexChatApproval from '~/src/routes/chat/codex-chat-approval.svelte';
import CodexFileChangePreview from './codex-file-change-preview.svelte';
import { fileChangeStep, reviewTitle } from './review-items.ts';

afterEach(cleanup);

const move = { path: '/work/notes.md', movePath: '/elsewhere/notes.md', diff: '@@ -1 +1 @@\n-a…' };
const other = { path: '/work/other.md', diff: '@@ -1 +1 @@\n-a\n+b' };

const review = (
  changes: { path: string; movePath?: string; diff: string; kind?: 'add' | 'delete' }[],
  place: { insideFolder?: true; hostFolder?: true | 'unknown'; grantRoot?: string } = {},
) =>
  humanWaitFixture({
    child: {
      childRunId: 'worker',
      protocol: 'codex',
      action: 'file-change',
      cwd: '/work',
      fileCount: changes.length,
      changes,
      ...place,
    },
  });

const textOf = (element: Element) => element.textContent?.replaceAll(/\s+/g, ' ') ?? '';

test('the question names both ends of a move, and one path for any other change', () => {
  expect(reviewTitle(review([move]))).toBe('Move /work/notes.md to /elsewhere/notes.md?');
  expect(reviewTitle(review([other]))).toBe('Change /work/other.md?');
});

test('the question names the folder only when every file is inside it', () => {
  expect(reviewTitle(review([other, move]))).toBe('Change 2 files?');
  expect(reviewTitle(review([other, move], { insideFolder: true }))).toBe(
    'Change 2 files in /work?',
  );
});

test('a chat says when files may be outside the folder, and which folder Codex asks to write to', () => {
  const props = { agent: 'Codex', decide: async () => {} };
  const card = (place: Parameters<typeof review>[1]) => {
    const { container } = render(CodexChatApproval, {
      ...props,
      review: review([other, move], place),
    });
    const text = textOf(container);
    cleanup();
    return text;
  };
  const outside = 'It wants to change 2 files, possibly outside /work.';
  const asksFor = 'It also asks to write to /srv.';
  expect(card({})).toContain(outside);
  expect(card({})).not.toContain('It also asks');
  expect(card({ insideFolder: true })).not.toContain('outside');
  expect(card({ grantRoot: '/srv' })).toContain(outside);
  expect(card({ grantRoot: '/srv' })).toContain(asksFor);
  expect(card({ grantRoot: '/srv', insideFolder: true })).toContain(asksFor);
});

const command = (more: {
  hostFolder?: true | 'unknown';
  rememberScope?: { kind: 'command'; program: string };
}) =>
  humanWaitFixture({
    child: {
      childRunId: 'worker',
      protocol: 'codex',
      action: 'command',
      command: 'sh build.sh',
      cwd: '/work',
      ...more,
    },
  });

test('a chat offers the exact command for the rest of it, or says why it asks every time', () => {
  const props = { agent: 'Codex', decide: async () => {} };
  const why = 'so you’re asked every time.';
  const offered = render(CodexChatApproval, {
    ...props,
    review: command({ rememberScope: { kind: 'command', program: 'sh' } }),
  });
  expect(
    offered.getByRole('checkbox', { name: 'Allow this exact command for the rest of this chat' }),
  ).toBeTruthy();
  expect(textOf(offered.container)).not.toContain(why);
  cleanup();
  for (const [hostFolder, says] of [
    [true, 'This can change Interborough’s own files, '],
    ['unknown', 'Interborough can’t tell whether this changes its own files, '],
  ] as const) {
    for (const asked of [command({ hostFolder }), review([other], { hostFolder })]) {
      const { container, queryByRole } = render(CodexChatApproval, { ...props, review: asked });
      expect(queryByRole('checkbox')).toBeNull();
      expect(textOf(container)).toContain(`${says}${why}`);
      cleanup();
    }
  }
});

test('a new file says new, and one that goes away says deleted', () => {
  // The content of a whole file is not a patch, so its lines are not counted.
  const whole = (kind: 'add' | 'delete') => ({ path: `/work/${kind}.md`, diff: '+a\n-b', kind });
  const props = { agent: 'Codex', decide: async () => {} };
  for (const [kind, word] of [
    ['add', 'new'],
    ['delete', 'deleted'],
  ] as const) {
    const one = render(CodexChatApproval, { ...props, review: review([whole(kind)]) });
    expect(textOf(one.container.querySelector('dl')!)).toMatch(new RegExp(`Change ${word}`));
    cleanup();
  }
  const { container } = render(CodexFileChangePreview, {
    changes: [whole('add'), whole('delete'), other],
    fileCount: 3,
  });
  const lines = [...container.querySelectorAll('p')].map((line) => textOf(line).trim());
  expect(lines).toEqual([
    '/work/add.md new',
    '/work/delete.md deleted',
    '/work/other.md 1 added, 1 removed',
  ]);
});

test('a name writes out each character that hides or turns the words around it', () => {
  const path = '/work/a\u{202e}dm.txt\u{200b}\u{a0}\u{3164}\n b.md';
  const shown = '/work/a⟨U+202E⟩dm.txt⟨U+200B⟩⟨U+00A0⟩⟨U+3164⟩⟨U+000A⟩ b.md';
  const hidden = [{ path, movePath: path, diff: '' }];
  expect(reviewTitle(review(hidden))).toBe(`Move ${shown} to ${shown}?`);
  expect(fileChangeStep({ changes: hidden, fileCount: 1 })).toBe(`Asked to move ${shown}`);
  const props = { agent: 'Codex', decide: async () => {} };
  for (const changes of [hidden, [...hidden, other]]) {
    const { container } = render(CodexChatApproval, { ...props, review: review(changes) });
    expect(textOf(container)).toContain(shown);
    expect(container.innerHTML).not.toMatch(/[\u{202e}\u{200b}\u{3164}]/u);
    cleanup();
  }
});

test('a chat says the step as the question does', () => {
  const props = { agent: 'Codex', decide: async () => {} };
  const step = (changes: Parameters<typeof review>[0]) => {
    const { container } = render(CodexChatApproval, { ...props, review: review(changes) });
    const text = textOf(container.querySelector('.codex-review-step__row')!);
    cleanup();
    return text;
  };
  expect(step([move])).toContain('Asked to move /work/notes.md');
  expect(step([other])).toContain('Asked to change /work/other.md');
  expect(step([move, other])).toContain('Asked to change 2 files');
  expect(fileChangeStep({})).toBe('Asked to change files');
  expect(fileChangeStep({ fileCount: 1 })).toBe('Asked to change a file');
});

test('a move without a change to its lines shows no counts and no patch', () => {
  const props = { agent: 'Codex', decide: async () => {} };
  const renamed = { ...move, diff: '' };
  const one = render(CodexChatApproval, { ...props, review: review([renamed]) });
  expect(textOf(one.container)).not.toMatch(/added|Show all/);
  cleanup();
  const { container } = render(CodexFileChangePreview, { changes: [renamed, other], fileCount: 2 });
  const [first, second] = [...container.querySelectorAll('p')].map(textOf);
  expect(first).not.toContain('added');
  expect(second).toContain('1 added, 1 removed');
  expect(container.querySelectorAll('.cinder-source-diff-viewer')).toHaveLength(1);
});

test('the label over the files counts them', () => {
  const props = { agent: 'Codex', decide: async () => {} };
  const labels = (changes: Parameters<typeof review>[0]) => {
    const { container } = render(CodexChatApproval, { ...props, review: review(changes) });
    const terms = [...container.querySelectorAll('dt')].map(textOf);
    cleanup();
    return terms.map((term) => term.trim());
  };
  expect(labels([other])).toEqual(['File', 'Change']);
  expect(labels([move, other])).toEqual(['Files', 'Change']);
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
