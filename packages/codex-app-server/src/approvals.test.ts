import { expect, test } from 'bun:test';

import { pendingFileChanges } from './approvals.ts';

const ids = { threadId: 'thread-1', turnId: 'turn-1' };

/** The preview a question gets after Codex describes `changes` in a started item. */
function previewOf(changes: unknown) {
  const pending = pendingFileChanges();
  pending.observe({
    method: 'item/started',
    params: { ...ids, item: { type: 'fileChange', id: 'item-1', changes } },
  });
  return pending.forRequest({ ...ids, itemId: 'item-1' });
}

const add = (path: string) => ({ path, kind: { type: 'add' }, diff: '+new' });

test('a preview names both ends of a move, also when its diff is cut', () => {
  const diff = `+${'x'.repeat(5000)}\n\nMoved to: /elsewhere/b.md`;
  const preview = previewOf([
    { path: '/work/a.md', kind: { type: 'update', move_path: '/outside/b.md' }, diff },
    { path: '/work/c.md', kind: { type: 'update', move_path: null }, diff: '+new' },
    { path: '/work/d.md', kind: { type: 'delete' }, diff: '-old' },
  ]);
  expect(preview).toMatchObject({
    fileCount: 3,
    complete: true,
    changes: [
      { path: '/work/a.md', movePath: '/outside/b.md' },
      { path: '/work/c.md' },
      { path: '/work/d.md' },
    ],
  });
  expect(preview?.changes[0]?.diff).toHaveLength(4000);
  expect(preview?.changes[1]).not.toHaveProperty('movePath');
});

test('a preview marks a file that is new and one that goes away, and no other', () => {
  const preview = previewOf([
    add('/work/a.md'),
    { path: '/work/b.md', kind: { type: 'delete' }, diff: 'old' },
    { path: '/work/c.md', kind: { type: 'update', move_path: null }, diff: '+new' },
  ]);
  expect(preview?.changes.map(({ kind }) => kind)).toEqual(['add', 'delete', undefined]);
});

test('a preview shows where an entry moves a file, also when its kind has no moves', () => {
  const entry = { ...add('/work/a.md'), kind: { type: 'add', move_path: '/outside/b.md' } };
  expect(previewOf([entry])?.changes).toMatchObject([{ movePath: '/outside/b.md' }]);
});

test('the patch of a move ends before the target Codex adds to it', () => {
  const kind = { type: 'update', move_path: '/work/b.md' };
  const diffOf = (diff: string) =>
    previewOf([{ path: '/work/a.md', kind, diff }])?.changes[0]?.diff;
  expect(diffOf('@@ -1 +1 @@\n-a\n+b\n\nMoved to: /work/b.md')).toBe('@@ -1 +1 @@\n-a\n+b');
  expect(diffOf('\n\nMoved to: /work/b.md')).toBe('');
  // Another ending is the file's own text.
  expect(diffOf('+a\n\nMoved to: /work/c.md')).toBe('+a\n\nMoved to: /work/c.md');
});

test('a preview is gone once its change is finished', () => {
  const pending = pendingFileChanges();
  const item = { type: 'fileChange', id: 'item-1', changes: [add('/work/a.md')] };
  pending.observe({ method: 'item/started', params: { ...ids, item } });
  expect(pending.forRequest({ ...ids, itemId: 'item-1' })).toBeDefined();
  pending.observe({ method: 'item/completed', params: { ...ids, item } });
  expect(pending.forRequest({ ...ids, itemId: 'item-1' })).toBeUndefined();
});

test('a preview is complete up to 32 files', () => {
  const many = (count: number) => previewOf(Array.from({ length: count }, (_, i) => add(`/${i}`)));
  expect(many(32)).toMatchObject({ fileCount: 32, complete: true });
  expect(many(33)).toMatchObject({ fileCount: 33, complete: false });
  expect(many(33)?.changes).toHaveLength(32);
});

for (const [name, entry] of [
  ['no kind', { path: '/work/a.md', diff: '+new' }],
  ['a kind it does not know', { ...add('/work/a.md'), kind: { type: 'copy' } }],
  [
    'a kind it does not know that moves nothing',
    { ...add('/work/a.md'), kind: { type: 'copy', move_path: null } },
  ],
  ['an add that also moves', { ...add('/a'), kind: { type: 'add', move_path: '/b' } }],
  ['an add whose move target is not text', { ...add('/a'), kind: { type: 'add', move_path: 1 } }],
  ['a delete that also moves', { ...add('/a'), kind: { type: 'delete', move_path: '/b' } }],
  ['a kind that is only a name', { ...add('/work/a.md'), kind: 'add' }],
  ['an update that does not say whether it moves', { ...add('/a'), kind: { type: 'update' } }],
  ['a move target that is not text', { ...add('/a'), kind: { type: 'update', move_path: 1 } }],
  ['a path that is not text', { ...add('/a'), path: 1 }],
  ['a diff that is not text', { ...add('/a'), diff: null }],
] as const) {
  test(`a preview with ${name} is not complete`, () => {
    expect(previewOf([add('/work/b.md'), entry])).toMatchObject({ fileCount: 2, complete: false });
  });
}

test('a preview of a patch that is still being written is not complete', () => {
  const pending = pendingFileChanges();
  const update = { ...ids, itemId: 'item-1', changes: [add('a.md')] };
  pending.observe({ method: 'item/fileChange/patchUpdated', params: update });
  expect(pending.forRequest(update)).toMatchObject({ fileCount: 1, complete: false });
});
