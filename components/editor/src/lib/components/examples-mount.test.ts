import { describeExampleMounts } from '@lostgradient/component-tooling/test/example-mounts.ts';
import { afterEach, expect, test } from 'bun:test';
import { compile } from 'svelte/compiler';

await describeExampleMounts(import.meta.dirname);

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: UnresolvedOnlyExample } =
  await import('./diff-review-comments/examples/unresolved-only.example.svelte');

afterEach(cleanup);

test('compiles without reactive-state or other Svelte warnings', async () => {
  const source = await Bun.file(
    new URL('./diff-review-comments/examples/unresolved-only.example.svelte', import.meta.url),
  ).text();
  const result = compile(source, {
    filename: 'unresolved-only.example.svelte',
    generate: 'client',
  });
  expect(result.warnings).toEqual([]);
});

test('seeds an open and a resolved comment so the filter visibly hides one, and keeps changes reactive', async () => {
  render(UnresolvedOnlyExample);

  const comment = 'Please double check this paragraph.';
  const resolvedComment = 'The typo in the intro is fixed.';
  expect(screen.getByText(comment)).toBeTruthy();
  expect(screen.getByText(resolvedComment)).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: 'Unresolved only' }));
  expect(screen.getByText(comment)).toBeTruthy();
  expect(screen.queryByText(resolvedComment)).toBeNull();

  await fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  expect(screen.getByText('No unresolved comments.')).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: 'All comments' }));
  expect(screen.getByText(comment)).toBeTruthy();
  expect(screen.getAllByText('Resolved')).toHaveLength(2);
});
