/// <reference lib="dom" />
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import type { RejectedFile } from '@lostgradient/file-upload/components/file-upload/file-upload.types.ts';
import { quietFor, setupHappyDom, waitUntil } from '@lostgradient/testing';
import {
  fakeDataTransfer,
  fakeDropEvent,
  UNREADABLE,
  type FakeFolder,
} from '@lostgradient/testing/dropped-entries';
import type { DropZoneProps } from './drop-zone.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { flushSync } = await import('svelte');
const { default: DropZone } = await import('./drop-zone.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const file = (name: string, type = '') => new File(['x'], name, { type });
const SKILL: FakeFolder = { 'run.ts': file('run.ts'), docs: { deep: { 'a.md': file('a.md') } } };

function renderZone(props: Record<string, unknown> = {}) {
  const onFilesAccepted = mock((_files: File[]) => {});
  const onFilesWithPaths = mock((_files: Array<{ file: File; path: string }>) => {});
  const onReject = mock((_files: RejectedFile[]) => {});
  const view = render(DropZone, {
    props: { onFilesAccepted, onFilesWithPaths, onReject, ...props } as DropZoneProps,
  });
  const zone = view.container.querySelector<HTMLElement>('.cinder-drop-zone')!;
  return { view, zone, onFilesAccepted, onFilesWithPaths, onReject };
}

function drop(dropped: FakeFolder, options?: Parameters<typeof fakeDataTransfer>[1]) {
  window.dispatchEvent(fakeDropEvent(fakeDataTransfer(dropped, options)));
  flushSync();
}

const settled = (zone: HTMLElement) =>
  waitUntil(() => !zone.hasAttribute('aria-busy'), { message: 'the folder read to finish' });

const pathsOf = (items: Array<{ path: string }>) => items.map((item) => item.path);

const reasons = (entries: RejectedFile[]) => entries.map((entry) => [entry.path, entry.reason]);

describe('DropZone with foldersAllowed', () => {
  test('delivers every file in a dropped folder with its path', async () => {
    const { zone, onFilesAccepted, onFilesWithPaths } = renderZone({ foldersAllowed: true });
    drop({ skill: SKILL });
    expect(zone.getAttribute('aria-busy')).toBe('true');
    await settled(zone);
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual([
      'skill/run.ts',
      'skill/docs/deep/a.md',
    ]);
    expect(onFilesAccepted.mock.calls[0]![0].map((item) => item.name)).toEqual(['run.ts', 'a.md']);
  });

  test('shows and announces that a folder is being read, until it has been', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { zone } = renderZone({ foldersAllowed: true });
    const announced = () => document.querySelector('[aria-live]')?.textContent;
    drop({ skill: SKILL }, { gate });
    expect(zone.hasAttribute('data-cinder-active')).toBe(true);
    expect(zone.textContent?.trim()).toBe('Reading folder…');
    await waitUntil(() => announced() === 'Reading folder…', { message: 'the announcement' });
    release();
    await settled(zone);
    expect(zone.hasAttribute('data-cinder-active')).toBe(false);
  });

  test('delivers a loose file and a folder of two as three files', async () => {
    const { zone, onFilesAccepted } = renderZone({ foldersAllowed: true });
    drop({ 'notes.md': file('notes.md'), pair: { a: file('a'), b: file('b') } });
    await settled(zone);
    expect(onFilesAccepted.mock.calls[0]![0]).toHaveLength(3);
  });

  test('rejects a file in a folder that accept does not match, by path', async () => {
    const { zone, onFilesWithPaths, onReject } = renderZone({
      foldersAllowed: true,
      accept: '.ts',
    });
    drop({ skill: SKILL });
    await settled(zone);
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual(['skill/run.ts']);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([['skill/docs/deep/a.md', 'wrong-type']]);
  });

  test('delivers what it can read and rejects the rest as unreadable', async () => {
    const { zone, onFilesAccepted, onReject } = renderZone({ foldersAllowed: true });
    drop({ three: { a: file('a'), b: UNREADABLE, c: file('c') } });
    await settled(zone);
    expect(onFilesAccepted.mock.calls[0]![0]).toHaveLength(2);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([['three/b', 'unreadable']]);
  });

  test.each(['drops again', 'unmounts', 'is disabled', 'is disabled and enabled again'] as const)(
    'calls nothing for a drop still being read when it %s',
    async (action) => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { view, onFilesAccepted, onFilesWithPaths, onReject } = renderZone({
        foldersAllowed: true,
      });
      drop({ first: { 'first.md': file('first.md'), bad: UNREADABLE } }, { gate });
      if (action === 'drops again') drop({ second: { 'second.md': file('second.md') } });
      else if (action === 'unmounts') view.unmount();
      else await view.rerender({ disabled: true });
      if (action === 'is disabled and enabled again') await view.rerender({ disabled: false });
      release();
      await quietFor(20);
      const paths = onFilesWithPaths.mock.calls.flatMap(([items]) => pathsOf(items));
      expect(paths).toEqual(action === 'drops again' ? ['second/second.md'] : []);
      expect(onFilesAccepted).toHaveBeenCalledTimes(paths.length);
      expect(onReject).not.toHaveBeenCalled();
    },
  );
});

describe('DropZone without foldersAllowed', () => {
  test('delivers no file from a folder and rejects it once', () => {
    const { onFilesAccepted, onReject } = renderZone();
    drop({ skill: SKILL, other: {} });
    expect(onFilesAccepted).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([
      ['skill', 'folder'],
      ['other', 'folder'],
    ]);
  });

  test('still delivers a loose file dropped beside a folder', () => {
    const { onFilesWithPaths } = renderZone();
    drop({ 'notes.md': file('notes.md'), skill: SKILL });
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual(['notes.md']);
  });

  test('warns when a folder is dropped and nothing can say so', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    renderZone({ onReject: undefined });
    drop({ skill: SKILL });
    expect(warn.mock.calls[0]![0]).toContain('[cinder/DropZone]');
    warn.mockRestore();
  });
});
