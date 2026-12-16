import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, cleanup, fireEvent, waitFor } = await import('@testing-library/svelte');
const { default: ChatMessageAssets } = await import('./chat-message-assets.svelte');
const { DEFAULT_CHAT_MESSAGE_ASSET_LABELS, messageAssetKind } =
  await import('./chat-message-assets.ts');

afterEach(() => cleanup());

describe('the size on a download label', () => {
  test('prints a whole unit without a decimal and a fractional one with a single decimal', () => {
    const { download } = DEFAULT_CHAT_MESSAGE_ASSET_LABELS;
    expect(download('plan.pdf', 4096)).toBe('plan.pdf, 4 KB');
    expect(download('plan.pdf', 1536)).toBe('plan.pdf, 1.5 KB');
    expect(download(undefined, 12 * 1024 * 1024)).toBe('Download file, 12 MB');
  });
});

describe('the kind of a file on a row', () => {
  test('shows an image, plays audio and video, and offers anything else as a download', () => {
    expect(messageAssetKind('image/png')).toBe('image');
    expect(messageAssetKind('IMAGE/JPEG; charset=binary')).toBe('image');
    expect(messageAssetKind('audio/mpeg')).toBe('audio');
    expect(messageAssetKind('video/mp4')).toBe('video');
    expect(messageAssetKind('application/pdf')).toBe('file');
    expect(messageAssetKind('')).toBe('file');
  });

  test('keeps SVG a download, because it can carry script', () => {
    expect(messageAssetKind('image/svg+xml')).toBe('file');
  });
});

describe('files drawn from addresses the host supplies (X5, COR-2724)', () => {
  test('draws an image, audio, video and a download, each from the address it was given', () => {
    const { container } = render(ChatMessageAssets, {
      props: {
        role: 'assistant',
        assets: [
          { url: '/files/one.png', mediaType: 'image/png' },
          { url: '/files/two.mp3', mediaType: 'audio/mpeg' },
          { url: '/files/three.mp4', mediaType: 'video/mp4' },
          { url: '/files/four.pdf', mediaType: 'application/pdf', name: 'plan.pdf', size: 2048 },
        ],
      },
    });
    const list = container.querySelector('ul.chat-message-assets');
    expect(list?.getAttribute('aria-label')).toBe('Files');
    expect(list?.getAttribute('data-role')).toBe('assistant');
    const kinds = [...container.querySelectorAll('li.chat-message-asset')].map((item) =>
      item.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['image', 'audio', 'video', 'file']);
    expect(container.querySelector('li[data-kind="image"] img')?.getAttribute('src')).toBe(
      '/files/one.png',
    );
    expect(container.querySelector('li[data-kind="audio"] audio')?.getAttribute('src')).toBe(
      '/files/two.mp3',
    );
    expect(container.querySelector('li[data-kind="video"] video')?.getAttribute('src')).toBe(
      '/files/three.mp4',
    );
    const download = container.querySelector('li[data-kind="file"] a');
    expect(download?.getAttribute('href')).toBe('/files/four.pdf');
    expect(download?.hasAttribute('download')).toBe(true);
    expect(download?.textContent?.trim()).toBe('plan.pdf, 2 KB');
  });

  test('a download with neither name nor size says so, and never names its media type', () => {
    const { container } = render(ChatMessageAssets, {
      props: {
        role: 'user',
        assets: [{ url: '/files/blob', mediaType: 'application/octet-stream' }],
      },
    });
    expect(container.querySelector('a')?.textContent?.trim()).toBe('Download file');
    expect(container.textContent).not.toContain('octet-stream');
  });

  test('an SVG is a download link, not an image element', () => {
    const { container } = render(ChatMessageAssets, {
      props: { role: 'user', assets: [{ url: '/files/logo.svg', mediaType: 'image/svg+xml' }] },
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[download]')?.getAttribute('href')).toBe('/files/logo.svg');
  });

  test('a broken image keeps its place, names what did not load and retries on Retry', async () => {
    const { container } = render(ChatMessageAssets, {
      props: { role: 'assistant', assets: [{ url: '/files/missing.png', mediaType: 'image/png' }] },
    });
    const image = container.querySelector('img');
    if (image === null) throw new Error('The image did not render.');
    await fireEvent.error(image);
    await waitFor(() =>
      expect(container.querySelector('.message-attachment')?.hasAttribute('data-unavailable')).toBe(
        true,
      ),
    );
    expect(container.querySelector('.message-attachment-unavailable-text')?.textContent).toMatch(
      /Image 1\s+didn't load/,
    );
    const retry = container.querySelector('.message-attachment-retry');
    expect(retry?.getAttribute('aria-label')).toBe('Retry loading Image 1');
    await fireEvent.click(retry!);
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
  });

  test('numbers each tile from the position the host gives, so two rows never both read Image 1 (X5)', async () => {
    const { container } = render(ChatMessageAssets, {
      props: {
        role: 'user',
        firstPosition: 2,
        assets: [{ url: '/files/second.png', mediaType: 'image/png' }],
      },
    });
    await fireEvent.error(container.querySelector('img')!);
    await waitFor(() =>
      expect(container.querySelector('.message-attachment-retry')).not.toBeNull(),
    );
    expect(container.querySelector('.message-attachment-unavailable-text')?.textContent).toMatch(
      /Image 2\s+didn't load/,
    );
  });

  test('says its words in the host’s voice when it replaces them', () => {
    const { container } = render(ChatMessageAssets, {
      props: {
        role: 'user',
        assets: [{ url: '/files/a.mp3', mediaType: 'audio/mpeg' }],
        labels: { list: 'Anhänge', audio: (position: number) => `Klang ${position}` },
      },
    });
    expect(container.querySelector('ul')?.getAttribute('aria-label')).toBe('Anhänge');
  });

  test('draws nothing for no files', () => {
    const { container } = render(ChatMessageAssets, { props: { role: 'user', assets: [] } });
    expect(container.querySelector('ul')).toBeNull();
  });
});
