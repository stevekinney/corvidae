/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import type { RejectedFile } from '@lostgradient/file-upload/components/file-upload/file-upload.types.ts';
import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import: testing-library reads
// `globalThis.document` at module-init, so happy-dom's globals are registered first.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { flushSync } = await import('svelte');
const { default: DropZone } = await import('./drop-zone.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function createFile(name: string, type: string): File {
  return new File(['x'], name, { type });
}

function createFileList(files: File[]): FileList {
  const fileList = {
    length: files.length,
    item: (index: number) => files[index] ?? null,
    [Symbol.iterator]: function* iterator() {
      for (const file of files) yield file;
    },
  } as FileList & { [index: number]: File };
  files.forEach((file, index) => {
    fileList[index] = file;
  });
  return fileList;
}

function dragEvent(type: string, files: File[], types: string[] = ['Files']): DragEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', {
    configurable: true,
    value: { files: createFileList(files), types, dropEffect: 'none' },
  });
  return event;
}

function pasteEvent(files: File[]): ClipboardEvent {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: { files: createFileList(files), types: ['Files'] },
  });
  return event;
}

/** Dispatches on the window, then lets Svelte write what the event changed. */
function send(event: Event) {
  window.dispatchEvent(event);
  flushSync();
}

function overlayOf(container: HTMLElement): HTMLElement {
  const overlay = container.querySelector<HTMLElement>('.cinder-drop-zone');
  if (overlay === null) throw new Error('Expected the overlay');
  return overlay;
}

const pdf = () => createFile('report.pdf', 'application/pdf');
const png = () => createFile('photo.png', 'image/png');

describe('DropZone overlay', () => {
  test('a file drag entering the window activates the overlay', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });
    const overlay = overlayOf(container);
    expect(overlay.hasAttribute('data-cinder-active')).toBe(false);

    send(dragEvent('dragenter', []));

    expect(overlay.hasAttribute('data-cinder-active')).toBe(true);
  });

  test('a drag with no files leaves the overlay inactive', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });

    send(dragEvent('dragenter', [], ['text/plain']));
    send(dragEvent('dragenter', [], ['text/uri-list', 'text/plain']));

    expect(overlayOf(container).hasAttribute('data-cinder-active')).toBe(false);
  });

  test('two nested dragenters need two dragleaves to deactivate', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });
    const overlay = overlayOf(container);

    send(dragEvent('dragenter', []));
    send(dragEvent('dragenter', []));
    send(dragEvent('dragleave', []));
    expect(overlay.hasAttribute('data-cinder-active')).toBe(true);

    send(dragEvent('dragleave', []));
    expect(overlay.hasAttribute('data-cinder-active')).toBe(false);
  });

  test('a dragleave that carries no dataTransfer still counts', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });
    send(dragEvent('dragenter', []));

    const leave = new Event('dragleave', { bubbles: true }) as DragEvent;
    Object.defineProperty(leave, 'dataTransfer', { configurable: true, value: null });
    send(leave);

    expect(overlayOf(container).hasAttribute('data-cinder-active')).toBe(false);
  });

  test('a drop deactivates the overlay however deep the drag was', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });
    send(dragEvent('dragenter', []));
    send(dragEvent('dragenter', []));

    send(dragEvent('drop', [png()]));

    expect(overlayOf(container).hasAttribute('data-cinder-active')).toBe(false);
  });

  test('dragend deactivates the overlay', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });
    send(dragEvent('dragenter', []));
    send(dragEvent('dragenter', []));

    send(new Event('dragend'));

    expect(overlayOf(container).hasAttribute('data-cinder-active')).toBe(false);
  });

  test('the overlay shows the label and is hidden from assistive technology', () => {
    const { container } = render(DropZone, {
      props: { onFilesAccepted: () => {}, label: 'Drop screenshots anywhere' },
    });
    const overlay = overlayOf(container);

    expect(overlay.textContent?.trim()).toBe('Drop screenshots anywhere');
    expect(overlay.getAttribute('aria-hidden')).toBe('true');
  });

  test('the default label says what a drop does', () => {
    const { container } = render(DropZone, { props: { onFilesAccepted: () => {} } });
    expect(overlayOf(container).textContent?.trim()).toBe('Drop files to add them');
  });
});

describe('DropZone rejections', () => {
  test('onReject receives the files accept refuses on a drop, with FileUpload reasons', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    const onReject = mock((_files: RejectedFile[]) => {});
    render(DropZone, { props: { onFilesAccepted, onReject, accept: 'image/*' } });
    const accepted = png();
    const refused = pdf();

    send(dragEvent('drop', [accepted, refused]));

    expect(onFilesAccepted.mock.calls[0]?.[0]).toEqual([accepted]);
    expect(onReject).toHaveBeenCalledTimes(1);
    expect(onReject.mock.calls[0]?.[0]).toEqual([
      {
        file: refused,
        path: 'report.pdf',
        reason: 'wrong-type',
        message: 'report.pdf is not an accepted file type',
      },
    ]);
  });

  test('when every file is refused onReject is called and onFilesAccepted is not', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    const onReject = mock((_files: RejectedFile[]) => {});
    render(DropZone, { props: { onFilesAccepted, onReject, accept: 'image/*' } });

    send(dragEvent('drop', [pdf(), createFile('notes.txt', 'text/plain')]));

    expect(onFilesAccepted).not.toHaveBeenCalled();
    expect(onReject.mock.calls[0]?.[0].map((entry) => entry.path)).toEqual([
      'report.pdf',
      'notes.txt',
    ]);
  });

  test('onReject is not called when every file is allowed', () => {
    const onReject = mock((_files: RejectedFile[]) => {});
    render(DropZone, { props: { onFilesAccepted: () => {}, onReject, accept: 'image/*' } });

    send(dragEvent('drop', [png()]));
    send(dragEvent('drop', []));

    expect(onReject).not.toHaveBeenCalled();
  });

  test('onReject receives the files accept refuses on a paste', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    const onReject = mock((_files: RejectedFile[]) => {});
    render(DropZone, { props: { onFilesAccepted, onReject, paste: true, accept: 'image/*' } });
    const refused = pdf();

    send(pasteEvent([png(), refused]));

    expect(onFilesAccepted).toHaveBeenCalledTimes(1);
    expect(onReject.mock.calls[0]?.[0].map((entry) => entry.file)).toEqual([refused]);
  });

  test('a paste into a text field and a drop a nested target took reject nothing', () => {
    const onReject = mock((_files: RejectedFile[]) => {});
    render(DropZone, {
      props: { onFilesAccepted: () => {}, onReject, paste: true, accept: 'image/*' },
    });

    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    input.dispatchEvent(pasteEvent([pdf()]));

    const target = document.createElement('div');
    target.addEventListener('drop', (event) => event.preventDefault());
    document.body.append(target);
    target.dispatchEvent(dragEvent('drop', [pdf()]));

    expect(onReject).not.toHaveBeenCalled();
  });
});

describe('DropZone disabled', () => {
  test('a disabled zone shows no overlay and delivers and rejects nothing', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    const onReject = mock((_files: RejectedFile[]) => {});
    const { container } = render(DropZone, {
      props: { onFilesAccepted, onReject, paste: true, accept: 'image/*', disabled: true },
    });
    const overlay = overlayOf(container);

    send(dragEvent('dragenter', []));
    expect(overlay.hasAttribute('data-cinder-active')).toBe(false);
    const over = dragEvent('dragover', []);
    send(over);
    const drop = dragEvent('drop', [png(), pdf()]);
    send(drop);
    send(pasteEvent([png(), pdf()]));

    expect(overlay.hasAttribute('data-cinder-active')).toBe(false);
    expect(onFilesAccepted).not.toHaveBeenCalled();
    expect(onReject).not.toHaveBeenCalled();
    // The browser keeps its own behaviour for a drop this zone does not take.
    expect(over.defaultPrevented).toBe(false);
    expect(drop.defaultPrevented).toBe(false);
  });

  test('disabling closes an open overlay, and enabling again takes drops', async () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    const { container, rerender } = render(DropZone, { props: { onFilesAccepted } });
    const overlay = overlayOf(container);

    send(dragEvent('dragenter', []));
    expect(overlay.hasAttribute('data-cinder-active')).toBe(true);

    await rerender({ onFilesAccepted, disabled: true });
    flushSync();
    expect(overlay.hasAttribute('data-cinder-active')).toBe(false);
    send(dragEvent('drop', [png()]));
    expect(onFilesAccepted).not.toHaveBeenCalled();

    await rerender({ onFilesAccepted, disabled: false });
    flushSync();
    send(dragEvent('dragenter', []));
    expect(overlay.hasAttribute('data-cinder-active')).toBe(true);
    send(dragEvent('drop', [png()]));
    expect(onFilesAccepted).toHaveBeenCalledTimes(1);
  });
});

describe('DropZone drop', () => {
  test('hands over only the files the accept filter allows', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted, onReject: () => {}, accept: 'image/*' } });
    const accepted = png();
    const rejected = pdf();

    send(dragEvent('drop', [accepted, rejected]));

    expect(onFilesAccepted).toHaveBeenCalledTimes(1);
    expect(onFilesAccepted.mock.calls[0]?.[0]).toEqual([accepted]);
  });

  test('takes every file when no accept filter is set', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted } });
    const files = [png(), pdf()];

    send(dragEvent('drop', files));

    expect(onFilesAccepted.mock.calls[0]?.[0]).toEqual(files);
  });

  test('calls nothing when no dropped file is allowed', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted, onReject: () => {}, accept: 'image/*' } });

    const drop = dragEvent('drop', [pdf()]);
    send(drop);

    expect(onFilesAccepted).not.toHaveBeenCalled();
    // The browser must still not open the file in place of the page.
    expect(drop.defaultPrevented).toBe(true);
  });

  test('ignores a drop that carries no files', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted } });

    const drop = dragEvent('drop', [], ['text/plain']);
    send(drop);

    expect(onFilesAccepted).not.toHaveBeenCalled();
    expect(drop.defaultPrevented).toBe(false);
  });

  test('leaves a drop a nested drop target already took', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted } });
    const target = document.createElement('div');
    target.addEventListener('drop', (event) => event.preventDefault());
    document.body.append(target);

    target.dispatchEvent(dragEvent('drop', [png()]));

    expect(onFilesAccepted).not.toHaveBeenCalled();
  });

  test('a file dragover is cancelled so the window can take the drop', () => {
    render(DropZone, { props: { onFilesAccepted: () => {} } });

    const over = dragEvent('dragover', []);
    send(over);
    expect(over.defaultPrevented).toBe(true);

    const textOver = dragEvent('dragover', [], ['text/plain']);
    send(textOver);
    expect(textOver.defaultPrevented).toBe(false);
  });
});

describe('DropZone paste', () => {
  test('with paste set, pasted files reach onFilesAccepted through the accept filter', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, {
      props: { onFilesAccepted, onReject: () => {}, paste: true, accept: 'image/*' },
    });
    const accepted = png();

    send(pasteEvent([accepted, pdf()]));

    expect(onFilesAccepted).toHaveBeenCalledTimes(1);
    expect(onFilesAccepted.mock.calls[0]?.[0]).toEqual([accepted]);
  });

  test('without paste, a paste is left alone', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted } });

    send(pasteEvent([png()]));

    expect(onFilesAccepted).not.toHaveBeenCalled();
  });

  test('a paste into an input, a textarea or an editable element is left alone', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted, paste: true } });
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const nested = document.createElement('span');
    editable.append(nested);
    document.body.append(input, textarea, editable);

    for (const target of [input, textarea, editable, nested]) {
      const event = pasteEvent([png()]);
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }

    expect(onFilesAccepted).not.toHaveBeenCalled();
  });

  test('a paste with focus in an input is left alone even when it targets the page', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted, paste: true } });
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();

    send(pasteEvent([png()]));

    expect(onFilesAccepted).not.toHaveBeenCalled();
  });

  test('a paste with no files is left alone', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    render(DropZone, { props: { onFilesAccepted, paste: true } });

    const event = pasteEvent([]);
    send(event);

    expect(onFilesAccepted).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('DropZone lifecycle', () => {
  test('after unmount, the window no longer reaches the component', () => {
    const onFilesAccepted = mock((_files: File[]) => {});
    const { container, unmount } = render(DropZone, { props: { onFilesAccepted, paste: true } });
    const overlay = overlayOf(container);
    unmount();

    send(dragEvent('dragenter', []));
    send(dragEvent('drop', [png()]));
    send(pasteEvent([png()]));

    expect(overlay.hasAttribute('data-cinder-active')).toBe(false);
    expect(onFilesAccepted).not.toHaveBeenCalled();
  });
});
