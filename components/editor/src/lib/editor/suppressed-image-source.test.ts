import { renderMarkdown } from '@lostgradient/markdown';
import { describe, expect, test } from 'bun:test';
import { isSuppressedImageSource } from './suppressed-image-source.ts';

describe('isSuppressedImageSource', () => {
  test.each([
    'https://images.example/a.png',
    'HTTP://images.example/a.png',
    '//images.example/a.png',
    '/\\images.example/a.png',
    '\\\\images.example/a.png',
    'http://[not-a-host',
    'https://images.example/a.png?x=1&amp;y=<2>',
    ' https://images.example/a.png ',
  ])('holds back %j', (source) => {
    expect(isSuppressedImageSource(source)).toBe(true);
  });

  test.each([
    '',
    '/a.png',
    './a.png',
    'images/a.png',
    'data:image/png;base64,AA==',
    'blob:https://app.example/0000',
    'https-is-not-a-scheme.png',
  ])('lets %j through', (source) => {
    expect(isSuppressedImageSource(source)).toBe(false);
  });

  // The renderer caches by source and options, so an unsuppressed render must not answer for this.
  test('is not answered by an earlier render without suppression', () => {
    const source = 'https://images.example/cached.png';
    expect(renderMarkdown(`![](<${source}>)`).html).toContain('<img');
    expect(isSuppressedImageSource(source)).toBe(true);
  });
});
