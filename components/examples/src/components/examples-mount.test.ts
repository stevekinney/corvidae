import { describeExampleMounts } from '@lostgradient/component-tooling/test/example-mounts.ts';
import { expectSharedGroupLabelTypography } from '@lostgradient/component-tooling/test/group-label-typography.test-support.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

await describeExampleMounts(import.meta.dirname);

Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
  value: function () {
    this.setAttribute('open', '');
  },
  configurable: true,
  writable: true,
});
Object.defineProperty(HTMLDialogElement.prototype, 'close', {
  value: function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  },
  configurable: true,
  writable: true,
});

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: GroupedExample } =
  await import('./command-palette/examples/grouped.example.svelte');
const { default: SearchExample } =
  await import('./command-palette/examples/search-recent-actions.example.svelte');
const { default: BasicExample } =
  await import('./click-away-listener/examples/basic.example.svelte');
const { default: JsonDiffViewer } =
  await import('@lostgradient/json-diff-viewer/components/json-diff-viewer/json-diff-viewer.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

test('the grouped palette example uses the shared label for each named group', async () => {
  const { getByRole } = render(GroupedExample);
  await fireEvent.click(getByRole('button', { name: 'Open grouped palette' }));
  const groups = getByRole('listbox').querySelectorAll('[role="group"]');
  expect(groups).toHaveLength(2);
  for (const group of groups) {
    const heading = document.getElementById(group.getAttribute('aria-labelledby') ?? '');
    expect(heading?.matches('.cinder-command-group__label.cinder-group-label')).toBe(true);
  }
  const css = await Bun.file(
    new URL(
      '../../../command-palette/src/components/command-palette/command-palette.css',
      import.meta.url,
    ),
  ).text();
  expectSharedGroupLabelTypography(css, 'cinder-command-group__label');
});

test('the search example opens from a Cinder Button that shows its shortcut, not a hand-built button', async () => {
  const { container } = render(SearchExample);
  const trigger = container.querySelector('button');
  expect(trigger?.classList.contains('cinder-button')).toBe(true);
  expect(trigger?.querySelector('.cinder-button__shortcut')).not.toBeNull();
  expect(trigger?.getAttribute('style')).toBeNull();
});

describe('ClickAwayListener basic example', () => {
  test('closing with the Close button returns focus to the opener instead of dropping it on the body', async () => {
    const { getByRole, queryByText } = render(BasicExample);
    const opener = getByRole('button', { name: 'Open inline editor' });
    await fireEvent.click(opener);
    await tick();
    await fireEvent.click(getByRole('button', { name: 'Close' }));
    await tick();
    expect(queryByText('Click outside this box to dismiss it.')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('JsonDiffViewer public exports', () => {
  test('is exported from the Cinder entry point and re-exported from the panel kit', async () => {
    const root = await import('../../../core/src/index.ts');
    const panel = await import('@lostgradient/cinder/panel/index.ts');
    expect(root.JsonDiffViewer).toBe(JsonDiffViewer);
    expect(panel.JsonDiffViewer).toBe(JsonDiffViewer);
  });
});
