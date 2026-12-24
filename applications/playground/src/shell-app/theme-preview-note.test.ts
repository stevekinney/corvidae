/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, unmount } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

import ThemePreviewNote from './theme-preview-note.svelte';
import { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

setupHappyDom();

let mounted: ReturnType<typeof mount> | null = null;
let target: HTMLElement;

afterEach(() => {
  if (mounted !== null) void unmount(mounted);
  mounted = null;
  target.remove();
});

function show(place: 'preview' | 'sheet', state: 'livePreview' | 'previewIsLastValid'): string {
  const workbench = new ThemeWorkbenchState();
  Object.defineProperty(workbench, state, { get: () => true });
  target = document.createElement('div');
  document.body.append(target);
  mounted = mount(ThemePreviewNote, { target, props: { workbench, place } });
  flushSync();
  return target.textContent?.trim() ?? '';
}

// A line that appeared above Apply while a value was being dragged moved the control under the
// finger.
describe('a value not applied yet', () => {
  test.each(['livePreview', 'previewIsLastValid'] as const)(
    '%s: the sheet says nothing',
    (state) => {
      expect(show('sheet', state)).toBe('');
    },
  );

  test.each(['livePreview', 'previewIsLastValid'] as const)('%s: the preview says so', (state) => {
    expect(show('preview', state)).not.toBe('');
  });
});
