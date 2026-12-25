/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { isPlayableMediaSource } = await import('./media-player-state.svelte.ts');

describe('isPlayableMediaSource', () => {
  test.each([
    'https://example.com/a.mp4',
    'http://example.com/a.mp4',
    'blob:https://example.com/3f0c1d2e-0000-4000-8000-000000000000',
    'HTTPS://EXAMPLE.COM/A.MP4',
    '  https://example.com/a.mp4',
  ])('allows %s', (src) => {
    expect(isPlayableMediaSource(src)).toBe(true);
  });

  test.each([
    'javascript:alert(1)',
    'data:video/mp4;base64,AAAA',
    'file:///etc/passwd',
    'ftp://example.com/a.mp4',
    'about:blank',
    '',
    '   ',
    'http://',
  ])('rejects %p', (src) => {
    expect(isPlayableMediaSource(src)).toBe(false);
  });

  test('answers the same on a server, which has no document to resolve against', () => {
    const browserDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')!;
    Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true });
    try {
      expect(typeof document).toBe('undefined');
      expect(isPlayableMediaSource('/media/briefing.mp3')).toBe(true);
      expect(isPlayableMediaSource('clips/intro.mp4')).toBe(true);
      expect(isPlayableMediaSource('javascript:alert(1)')).toBe(false);
      expect(isPlayableMediaSource('data:video/mp4;base64,AAAA')).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'document', browserDocument);
    }
  });

  test('rejects an undefined source', () => {
    expect(isPlayableMediaSource(undefined)).toBe(false);
  });
});
