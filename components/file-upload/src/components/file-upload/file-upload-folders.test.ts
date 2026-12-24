/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { quietFor, requiredInstance, setupHappyDom, waitUntil } from '@lostgradient/testing';
import {
  fakeDataTransfer,
  fakeDropEvent,
  UNREADABLE,
  type FakeFolder,
} from '@lostgradient/testing/dropped-entries';
import type { FileUploadProps, RejectedFile } from './file-upload.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: FileUpload } = await import('./file-upload.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const file = (name: string, content = 'x') => new File([content], name);
const SKILL: FakeFolder = { 'run.ts': file('run.ts'), docs: { deep: { 'a.md': file('a.md') } } };

function renderUpload(props: Partial<FileUploadProps> = {}) {
  const onFilesAccepted = mock((_files: File[]) => {});
  const onFilesWithPaths = mock((_files: Array<{ file: File; path: string }>) => {});
  const onFilesChange = mock((_entries: unknown[]) => {});
  const onReject = mock((_files: RejectedFile[]) => {});
  const view = render(FileUpload, {
    onFilesAccepted,
    onFilesWithPaths,
    onFilesChange,
    onReject,
    ...props,
  });
  const zone = requiredInstance(
    view.container.querySelector('.cinder-file-upload__dropzone'),
    HTMLElement,
  );
  const rows = () =>
    Array.from(
      view.container.querySelectorAll('.cinder-file-upload__file-name'),
      (row) => row.textContent,
    );
  return { view, zone, rows, onFilesAccepted, onFilesWithPaths, onFilesChange, onReject };
}

async function drop(
  zone: HTMLElement,
  dropped: FakeFolder,
  options?: Parameters<typeof fakeDataTransfer>[1],
) {
  await fireEvent(zone, fakeDropEvent(fakeDataTransfer(dropped, options)));
}

const settled = (zone: HTMLElement) =>
  waitUntil(() => !zone.hasAttribute('aria-busy'), { message: 'the folder read to finish' });

const pathsOf = (items: Array<{ path: string }>) => items.map((item) => item.path);

const reasons = (entries: RejectedFile[]) => entries.map((entry) => [entry.path, entry.reason]);

const folderButton = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Choose folder',
  );

describe('FileUpload with foldersAllowed', () => {
  test('delivers every file in a dropped folder with its path, and names rows by it', async () => {
    const { zone, rows, onFilesAccepted, onFilesWithPaths } = renderUpload({
      foldersAllowed: true,
    });
    await drop(zone, { skill: SKILL });
    await settled(zone);
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual([
      'skill/run.ts',
      'skill/docs/deep/a.md',
    ]);
    expect(onFilesAccepted.mock.calls[0]![0]).toHaveLength(2);
    expect(rows()).toEqual(['skill/run.ts', 'skill/docs/deep/a.md']);
    // A path wraps: cut off at the end, every file of a long-named folder reads the same.
    const names = [...document.querySelectorAll('.cinder-file-upload__file-name')];
    expect(names.map((name) => name.classList.contains('cinder-_truncate'))).toEqual([
      false,
      false,
    ]);
    expect(names.map((name) => name.hasAttribute('data-cinder-path'))).toEqual([true, true]);
    // A line may break after each `/`, before it breaks inside a word.
    expect(names.map((name) => name.querySelectorAll('wbr').length)).toEqual([1, 3]);
  });

  test('delivers a loose file and a folder of two as three files', async () => {
    const { zone, onFilesAccepted } = renderUpload({ foldersAllowed: true });
    await drop(zone, { 'notes.md': file('notes.md'), pair: { a: file('a'), b: file('b') } });
    await settled(zone);
    expect(onFilesAccepted.mock.calls[0]![0]).toHaveLength(3);
  });

  test('takes a folder from the Choose folder button, whose input has no name', async () => {
    const { view, onFilesWithPaths } = renderUpload({ foldersAllowed: true, name: 'skill' });
    const input = requiredInstance(
      view.container.querySelector('input[webkitdirectory]'),
      HTMLInputElement,
    );
    const open = mock(() => {});
    input.click = open;
    await fireEvent.click(folderButton(view.container)!);
    expect(open).toHaveBeenCalledTimes(1);
    expect(input.getAttribute('name')).toBeNull();

    const chosen = file('run.ts');
    Object.defineProperty(chosen, 'webkitRelativePath', { value: 'skill/run.ts' });
    Object.defineProperty(input, 'files', { configurable: true, value: [chosen] });
    await fireEvent.change(input);
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual(['skill/run.ts']);
  });

  test('rejects by path what accept or maxSize refuses inside a folder', async () => {
    const { zone, onFilesWithPaths, onReject } = renderUpload({
      foldersAllowed: true,
      accept: '.md',
      maxSize: 4,
    });
    await drop(zone, {
      skill: { 'run.ts': file('run.ts'), 'big.md': file('big.md', 'xxxxx'), 'a.md': file('a.md') },
    });
    await settled(zone);
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual(['skill/a.md']);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([
      ['skill/run.ts', 'wrong-type'],
      ['skill/big.md', 'too-large'],
    ]);
  });

  test('stops reading at the first file past maxFiles, with one rejection', async () => {
    const reads: string[] = [];
    const { zone, onFilesAccepted, onReject } = renderUpload({
      foldersAllowed: true,
      maxFiles: 2,
      accept: '.md',
    });
    await drop(
      zone,
      {
        skill: {
          'skip.ts': file('skip.ts'),
          'a.md': file('a.md'),
          'b.md': file('b.md'),
          'c.md': file('c.md'),
          'd.md': file('d.md'),
          later: { 'e.md': file('e.md') },
        },
      },
      { batchSize: 4, onRead: (path) => reads.push(path) },
    );
    await settled(zone);
    expect(onFilesAccepted.mock.calls[0]![0]).toHaveLength(2);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([
      ['skill/skip.ts', 'wrong-type'],
      ['skill/c.md', 'too-many'],
    ]);
    expect(reads.at(-1)).toBe('skill/c.md');
  });

  test('delivers what it can read and rejects the rest as unreadable', async () => {
    const { zone, rows, onFilesAccepted, onReject } = renderUpload({ foldersAllowed: true });
    await drop(zone, { three: { a: file('a'), b: UNREADABLE, c: file('c') } });
    await settled(zone);
    expect(onFilesAccepted.mock.calls[0]![0]).toHaveLength(2);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([['three/b', 'unreadable']]);
    expect(rows()).toEqual(['three/a', 'three/c', 'three/b']);
  });

  test('counts a file the page added while the folder was being read toward maxFiles', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, zone, onFilesWithPaths, onFilesChange, onReject } = renderUpload({
      foldersAllowed: true,
      maxFiles: 2,
      files: [],
    });
    await drop(zone, { pair: { a: file('a'), b: file('b') } }, { gate });
    await view.rerender({ files: [{ id: 'held', file: file('held'), status: 'ready' }] });
    release();
    await settled(zone);
    expect(pathsOf(onFilesWithPaths.mock.calls[0]![0])).toEqual(['pair/a']);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([['pair/b', 'too-many']]);

    // The page holds what it was told, so the form submits exactly the accepted rows.
    const entries = onFilesChange.mock.calls[0]![0] as NonNullable<FileUploadProps['files']>;
    await view.rerender({ files: entries });
    const accepted = entries.filter((entry) => entry.rejectionReason === undefined);
    const input = requiredInstance(
      view.container.querySelector('input[type="file"]:not([webkitdirectory])'),
      HTMLInputElement,
    );
    expect(accepted.map((entry) => entry.file?.name)).toEqual(['held', 'a']);
    expect(Array.from(input.files ?? [], (item) => item.name)).toEqual(['held', 'a']);
  });

  test('shows and announces that a folder is being read, until it has been', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, zone } = renderUpload({ foldersAllowed: true });
    const visible = () => view.container.querySelector('.cinder-file-upload__reading');
    const announced = () => view.container.querySelector('[aria-live]')?.textContent;
    await drop(zone, { skill: SKILL }, { gate });
    expect(visible()?.textContent).toBe('Reading folder…');
    await waitUntil(() => announced() === 'Reading folder…', { message: 'the announcement' });
    release();
    await settled(zone);
    expect(visible() === null).toBe(true);
  });

  test('counts a file removed while the folder was being read as room again', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, zone, onFilesWithPaths, onReject } = renderUpload({
      foldersAllowed: true,
      maxFiles: 2,
    });
    await drop(zone, { 'held.md': file('held.md') });
    await drop(zone, { pair: { a: file('a'), b: file('b') } }, { gate });
    await fireEvent.click(
      requiredInstance(
        view.container.querySelector('[aria-label="Remove held.md"]'),
        HTMLButtonElement,
      ),
    );
    release();
    await settled(zone);
    expect(pathsOf(onFilesWithPaths.mock.calls[1]![0])).toEqual(['pair/a', 'pair/b']);
    expect(onReject).not.toHaveBeenCalled();
  });

  test.each(['drops again', 'unmounts', 'is disabled', 'is disabled and enabled again'] as const)(
    'calls nothing for a drop still being read when it %s',
    async (action) => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { view, zone, ...callbacks } = renderUpload({ foldersAllowed: true });
      await drop(zone, { first: { 'first.md': file('first.md'), bad: UNREADABLE } }, { gate });
      expect(zone.getAttribute('aria-busy')).toBe('true');
      if (action === 'drops again') await drop(zone, { 'second.md': file('second.md') });
      else if (action === 'unmounts') view.unmount();
      else await view.rerender({ disabled: true });
      if (action === 'is disabled and enabled again') await view.rerender({ disabled: false });
      release();
      await quietFor(20);
      const paths = callbacks.onFilesWithPaths.mock.calls.flatMap(([items]) => pathsOf(items));
      expect(paths).toEqual(action === 'drops again' ? ['second.md'] : []);
      expect(callbacks.onFilesAccepted).toHaveBeenCalledTimes(paths.length);
      expect(callbacks.onFilesChange).toHaveBeenCalledTimes(paths.length);
      expect(callbacks.onReject).not.toHaveBeenCalled();
    },
  );
});

describe('FileUpload without foldersAllowed', () => {
  test('has no Choose folder button or directory input', () => {
    const { view } = renderUpload();
    expect(folderButton(view.container)).toBeUndefined();
    expect(view.container.querySelector('input[webkitdirectory]')).toBeNull();
  });

  test('delivers no file from a folder and rejects it once', async () => {
    const { zone, rows, onFilesAccepted, onReject } = renderUpload();
    await drop(zone, { skill: SKILL });
    expect(onFilesAccepted).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(reasons(onReject.mock.calls[0]![0])).toEqual([['skill', 'folder']]);
    expect(rows()).toEqual(['skill']);
  });
});
