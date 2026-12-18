/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: VideoThumbnail } = await import('./video-thumbnail.svelte');
const { default: GridListItem } =
  await import('@lostgradient/grid-list/components/grid-list-item/grid-list-item.svelte');
const { createRawSnippet, flushSync, mount, unmount } = await import('svelte');
const { applyReducedMotionPreference } =
  await import('@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts');

/** Thumbnails mounted by hand into a grid item, which `cleanup` does not know about. */
const mounted: Array<ReturnType<typeof mount>> = [];

afterEach(() => {
  for (const instance of mounted.splice(0)) void unmount(instance);
  cleanup();
  applyReducedMotionPreference(document.documentElement, 'system');
});

const SOURCE = 'https://example.com/media/clip.mp4';
const LABEL = 'Clip preview';

function wrapperOf(container: HTMLElement): HTMLElement {
  return requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
}

function videoOf(container: HTMLElement): HTMLVideoElement {
  return requiredInstance(container.querySelector('video'), HTMLVideoElement);
}

/** Replaces `play`, `pause` and the position of a video with recorders. */
function recordPlayback(media: HTMLVideoElement, duration = 48) {
  const calls: string[] = [];
  media.play = () => {
    calls.push('play');
    return Promise.resolve();
  };
  media.pause = () => {
    calls.push('pause');
  };
  Object.defineProperty(media, 'duration', { configurable: true, value: duration });
  Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 0 });
  return calls;
}

async function loadMetadata(media: HTMLVideoElement, duration: number) {
  Object.defineProperty(media, 'duration', { configurable: true, value: duration });
  Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 0 });
  await fireEvent(media, new Event('loadedmetadata'));
}

describe('VideoThumbnail', () => {
  test('renders a muted, control-free video that loads only its metadata', () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    const media = videoOf(container);
    expect(media.muted).toBe(true);
    expect(media.hasAttribute('playsinline')).toBe(true);
    expect(media.hasAttribute('controls')).toBe(false);
    expect(media.getAttribute('preload')).toBe('metadata');
    expect(media.getAttribute('src')).toBe(SOURCE);
    expect(media.hasAttribute('aria-label')).toBe(false);
    expect(media.getAttribute('aria-hidden')).toBe('true');
  });

  test('ratio and fit map onto the wrapper like Image', () => {
    const { container } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      ratio: '16 / 9',
      fit: 'contain',
    });
    const wrapper = requiredInstance(
      container.querySelector('.cinder-video-thumbnail'),
      HTMLElement,
    );
    expect(wrapper.style.aspectRatio).toBe('16 / 9');
    expect(wrapper.getAttribute('data-cinder-fit')).toBe('contain');
  });

  test('the wrapper is the image: role img named by the label, with the video hidden', () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    const wrapper = wrapperOf(container);
    expect(wrapper.getAttribute('role')).toBe('img');
    expect(wrapper.getAttribute('aria-label')).toBe(LABEL);
    expect(wrapper.hasAttribute('aria-hidden')).toBe(false);
    expect(videoOf(container).getAttribute('aria-hidden')).toBe('true');
  });

  test('an empty label makes the thumbnail decorative', () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: '' });
    const wrapper = wrapperOf(container);
    expect(wrapper.hasAttribute('role')).toBe(false);
    expect(wrapper.hasAttribute('aria-label')).toBe(false);
    expect(wrapper.getAttribute('aria-hidden')).toBe('true');
    expect(videoOf(container).getAttribute('aria-hidden')).toBe('true');
  });

  test('merges a custom class and passes other attributes to the wrapper', () => {
    const { container } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      class: 'my-class',
      'data-probe': 'yes',
    });
    const wrapper = requiredInstance(
      container.querySelector('.cinder-video-thumbnail'),
      HTMLElement,
    );
    expect(wrapper.classList.contains('my-class')).toBe(true);
    expect(wrapper.getAttribute('data-probe')).toBe('yes');
  });
});

describe('VideoThumbnail poster', () => {
  test('poster sets the poster attribute and no seek happens', async () => {
    const { container } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      poster: 'https://example.com/p.jpg',
      posterTime: 3,
    });
    const media = videoOf(container);
    await loadMetadata(media, 48);
    expect(media.getAttribute('poster')).toBe('https://example.com/p.jpg');
    expect(media.currentTime).toBe(0);
  });

  test('posterTime seeks once the metadata loads, and the source carries no fragment', async () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL, posterTime: 3 });
    const media = videoOf(container);
    expect(media.currentTime).toBe(0);
    await loadMetadata(media, 48);
    expect(media.currentTime).toBe(3);
    expect(media.getAttribute('src')).toBe(SOURCE);
    expect(media.getAttribute('src')).not.toContain('#t=');
  });

  test('posterTime is clamped to the length', async () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL, posterTime: 99 });
    const media = videoOf(container);
    await loadMetadata(media, 48);
    expect(media.currentTime).toBe(48);
  });

  test('without posterTime or poster nothing seeks', async () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    const media = videoOf(container);
    await loadMetadata(media, 48);
    expect(media.currentTime).toBe(0);
  });

  // The thumbnail keeps no poster-frame flag of its own, so a new source that has not played shows
  // its own frame the way the first did: from `loadedmetadata`, with nothing carried over.
  test('a source change before any playback shows the new source at its poster time', async () => {
    const { container, rerender } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      posterTime: 3,
    });
    const media = videoOf(container);
    await loadMetadata(media, 48);
    expect(media.currentTime).toBe(3);

    await rerender({ src: 'https://example.com/media/other.mp4' });
    expect(media.getAttribute('src')).toBe('https://example.com/media/other.mp4');
    // The browser puts a new source back at its start; nothing seeks until its length is known.
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 0 });
    await loadMetadata(media, 30);
    expect(media.currentTime).toBe(3);
  });

  test('a source change clamps the poster time to the new source length', async () => {
    const { container, rerender } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      posterTime: 20,
    });
    const media = videoOf(container);
    await loadMetadata(media, 48);
    expect(media.currentTime).toBe(20);
    await rerender({ src: 'https://example.com/media/short.mp4' });
    await loadMetadata(media, 8);
    expect(media.currentTime).toBe(8);
  });
});

describe('VideoThumbnail posterTime changes after the metadata loaded', () => {
  /** Reports the element as having its metadata, as a hydrated page's element already does. */
  function hasMetadata(media: HTMLVideoElement, duration = 48) {
    Object.defineProperty(media, 'readyState', { configurable: true, value: 1 });
    Object.defineProperty(media, 'duration', { configurable: true, value: duration });
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 0 });
  }

  test('a new posterTime moves to the new frame', async () => {
    const { container, rerender } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      posterTime: 3,
    });
    const media = videoOf(container);
    hasMetadata(media);
    await rerender({ posterTime: 8 });
    expect(media.currentTime).toBe(8);
    await rerender({ posterTime: 99 });
    expect(media.currentTime).toBe(48);
  });

  test('a first posterTime applies to an element whose metadata arrived earlier', async () => {
    const { container, rerender } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    const media = videoOf(container);
    hasMetadata(media);
    await rerender({ posterTime: 5 });
    expect(media.currentTime).toBe(5);
  });

  test('nothing moves before the metadata is there', async () => {
    const { container, rerender } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      posterTime: 3,
    });
    const media = videoOf(container);
    Object.defineProperty(media, 'duration', { configurable: true, value: 48 });
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 0 });
    await rerender({ posterTime: 8 });
    expect(media.currentTime).toBe(0);
  });

  test('a poster image wins: a new posterTime does not seek', async () => {
    const { container, rerender } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      poster: 'https://example.com/p.jpg',
      posterTime: 3,
    });
    const media = videoOf(container);
    hasMetadata(media);
    await rerender({ posterTime: 8 });
    expect(media.currentTime).toBe(0);
  });

  test('a playing preview is not pulled back by a new posterTime', async () => {
    const { container, rerender } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      posterTime: 3,
    });
    const media = videoOf(container);
    hasMetadata(media);
    Object.defineProperty(media, 'paused', { configurable: true, value: false });
    media.currentTime = 12;
    await rerender({ posterTime: 8 });
    expect(media.currentTime).toBe(12);
  });
});

// A poster time that is not a position inside the video is ignored: the element stays where it is,
// and a preview that ends rests on the start.
describe('VideoThumbnail with a poster time that is not a position', () => {
  test.each([
    ['negative', -2],
    ['NaN', Number.NaN],
    ['positive infinite', Number.POSITIVE_INFINITY],
    ['negative infinite', Number.NEGATIVE_INFINITY],
  ])('a %s poster time is ignored, and a preview rests on the start', async (_name, posterTime) => {
    const { container } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      posterTime,
      previewOnHover: true,
    });
    const media = videoOf(container);
    await loadMetadata(media, 48);
    expect(media.currentTime).toBe(0);
    recordPlayback(media);
    const root = requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
    await fireEvent(root, new Event('pointerenter'));
    media.currentTime = 20;
    await fireEvent(root, new Event('pointerleave'));
    expect(media.currentTime).toBe(0);
  });
});

describe('VideoThumbnail source', () => {
  test.each([
    'javascript:alert(1)',
    'data:text/html,unsupported',
    'file:///etc/passwd',
    'ftp://example.com/clip',
    '',
  ])('never loads %p', (src) => {
    const { container } = render(VideoThumbnail, { src, label: LABEL });
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('[src]')).toBeNull();
    expect(container.querySelector('[data-cinder-unavailable]')).not.toBeNull();
  });

  test.each(['https://example.com/clip', 'http://example.com/clip', 'blob:https://example.com/id'])(
    'loads %s',
    (src) => {
      const { container } = render(VideoThumbnail, { src, label: LABEL });
      expect(videoOf(container).getAttribute('src')).toBe(src);
      expect(container.querySelector('[data-cinder-unavailable]')).toBeNull();
    },
  );

  test('a load error marks the thumbnail unavailable', async () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    await fireEvent(videoOf(container), new Event('error'));
    expect(container.querySelector('[data-cinder-unavailable]')).not.toBeNull();
  });
});

describe('VideoThumbnail previewOnHover', () => {
  function renderStandalone(props: Record<string, unknown>) {
    return render(VideoThumbnail, { src: SOURCE, label: LABEL, ...props });
  }

  /** A grid item holding the thumbnail in its `image` slot, as a gallery card does. */
  function renderInItem(props: Record<string, unknown>) {
    const { container } = render(GridListItem, {
      image: createRawSnippet(() => ({ render: () => '<div id="slot"></div>' })),
    });
    const slot = requiredInstance(container.querySelector('#slot'), HTMLElement);
    const instance = mount(VideoThumbnail, {
      target: slot,
      props: { src: SOURCE, label: LABEL, ...props },
    });
    mounted.push(instance);
    flushSync();
    const item = requiredInstance(container.querySelector('.cinder-grid-list__item'), HTMLElement);
    return { item, media: videoOf(container) };
  }

  test('pointerenter and focusin on its own root play; pointerleave and focusout pause', async () => {
    const { container } = renderStandalone({ previewOnHover: true });
    const media = videoOf(container);
    const calls = recordPlayback(media);
    const root = requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
    await fireEvent(root, new Event('pointerenter'));
    await fireEvent(root, new Event('pointerleave'));
    await fireEvent(root, new Event('focusin'));
    await fireEvent(root, new Event('focusout'));
    expect(calls).toEqual(['play', 'pause', 'play', 'pause']);
  });

  test('inside a grid item the item is the host, not the thumbnail', async () => {
    const { item, media } = renderInItem({ previewOnHover: true });
    const calls = recordPlayback(media);
    const thumbnail = requiredInstance(item.querySelector('.cinder-video-thumbnail'), HTMLElement);
    // The stretched link takes the pointer over the thumbnail, so the thumbnail hears nothing.
    await fireEvent(thumbnail, new Event('pointerenter'));
    expect(calls).toEqual([]);
    await fireEvent(item, new Event('pointerenter'));
    await fireEvent(item, new Event('pointerleave'));
    await fireEvent(item, new Event('focusin'));
    await fireEvent(item, new Event('focusout'));
    expect(calls).toEqual(['play', 'pause', 'play', 'pause']);
  });

  test('pausing seeks back to posterTime, or to the start without one', async () => {
    const withTime = renderStandalone({ previewOnHover: true, posterTime: 3 });
    const media = videoOf(withTime.container);
    recordPlayback(media);
    const root = requiredInstance(
      withTime.container.querySelector('.cinder-video-thumbnail'),
      HTMLElement,
    );
    await fireEvent(root, new Event('pointerenter'));
    media.currentTime = 20;
    await fireEvent(root, new Event('pointerleave'));
    expect(media.currentTime).toBe(3);

    cleanup();
    const withoutTime = renderStandalone({ previewOnHover: true });
    const other = videoOf(withoutTime.container);
    recordPlayback(other);
    const otherRoot = requiredInstance(
      withoutTime.container.querySelector('.cinder-video-thumbnail'),
      HTMLElement,
    );
    await fireEvent(otherRoot, new Event('pointerenter'));
    other.currentTime = 20;
    await fireEvent(otherRoot, new Event('pointerleave'));
    expect(other.currentTime).toBe(0);
  });

  // AC3, revised 2026-12-01: only focus or the pointer leaving the host pauses the preview.
  test.each([
    ['its own root', undefined],
    ['a grid item', 'item'],
  ] as const)(
    'a focusout whose new target is inside %s keeps playing; one leaving it pauses',
    async (_name, hostKind) => {
      let host: HTMLElement;
      let media: HTMLVideoElement;
      if (hostKind === 'item') {
        ({ item: host, media } = renderInItem({ previewOnHover: true }));
      } else {
        const { container } = renderStandalone({ previewOnHover: true });
        media = videoOf(container);
        host = requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
      }
      const calls = recordPlayback(media);
      const inside = document.createElement('button');
      host.append(inside);
      const outside = document.createElement('button');
      document.body.append(outside);
      try {
        await fireEvent(host, new Event('focusin'));
        await fireEvent(host, new FocusEvent('focusout', { relatedTarget: inside }));
        expect(calls).toEqual(['play']);
        await fireEvent(host, new FocusEvent('focusout', { relatedTarget: outside }));
        expect(calls).toEqual(['play', 'pause']);
        // Focus leaving the page, with no new target, also pauses.
        await fireEvent(host, new Event('focusin'));
        await fireEvent(host, new FocusEvent('focusout', { relatedTarget: null }));
        expect(calls).toEqual(['play', 'pause', 'play', 'pause']);
      } finally {
        outside.remove();
      }
    },
  );

  test('without previewOnHover the thumbnail never plays', async () => {
    const { container } = renderStandalone({});
    const media = videoOf(container);
    const calls = recordPlayback(media);
    const root = requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
    await fireEvent(root, new Event('pointerenter'));
    await fireEvent(root, new Event('focusin'));
    expect(calls).toEqual([]);
  });

  test('an unavailable source has no video to play', async () => {
    const { container } = renderStandalone({ previewOnHover: true, src: 'javascript:alert(1)' });
    const root = wrapperOf(container);
    await fireEvent(root, new Event('pointerenter'));
    await fireEvent(root, new Event('focusin'));
    await fireEvent(root, new Event('pointerleave'));
    expect(container.querySelector('video')).toBeNull();
  });

  test('under reduced motion it never calls play', async () => {
    applyReducedMotionPreference(document.documentElement, 'on');
    const { container } = renderStandalone({ previewOnHover: true });
    const media = videoOf(container);
    const calls = recordPlayback(media);
    const root = requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
    await fireEvent(root, new Event('pointerenter'));
    await fireEvent(root, new Event('focusin'));
    expect(calls).toEqual([]);
  });

  test('enabling reduced motion stops a running preview at its poster frame', async () => {
    const { container } = renderStandalone({ previewOnHover: true, posterTime: 3 });
    const media = videoOf(container);
    const calls = recordPlayback(media);
    Object.defineProperty(media, 'paused', {
      configurable: true,
      get: () => calls.at(-1) !== 'play',
    });
    const root = wrapperOf(container);
    await fireEvent(root, new Event('pointerenter'));
    media.currentTime = 20;
    applyReducedMotionPreference(document.documentElement, 'on');
    flushSync();
    expect(calls).toEqual(['play', 'pause']);
    expect(media.currentTime).toBe(3);
  });

  test('under the system reduced-motion query it never calls play', async () => {
    const original = window.matchMedia;
    const list = original.call(window, '');
    Object.defineProperties(list, {
      matches: { get: () => true },
      media: { get: () => '(prefers-reduced-motion: reduce)' },
    });
    window.matchMedia = () => list;
    try {
      const { container } = renderStandalone({ previewOnHover: true });
      const media = videoOf(container);
      const calls = recordPlayback(media);
      const root = requiredInstance(
        container.querySelector('.cinder-video-thumbnail'),
        HTMLElement,
      );
      await fireEvent(root, new Event('pointerenter'));
      expect(calls).toEqual([]);
    } finally {
      window.matchMedia = original;
    }
  });

  test('a rejected play call does not throw', async () => {
    const { container } = renderStandalone({ previewOnHover: true });
    const media = videoOf(container);
    recordPlayback(media);
    media.play = () => Promise.reject(new Error('blocked'));
    const root = requiredInstance(container.querySelector('.cinder-video-thumbnail'), HTMLElement);
    await fireEvent(root, new Event('pointerenter'));
    expect(media.paused).toBe(true);
  });
});

describe('VideoThumbnail unavailable state', () => {
  test('a blocked source draws a muted video-off glyph in the inset', () => {
    const { container } = render(VideoThumbnail, { src: 'javascript:alert(1)', label: LABEL });
    const wrapper = wrapperOf(container);
    expect(wrapper.hasAttribute('data-cinder-unavailable')).toBe(true);
    const glyph = requiredInstance(
      wrapper.querySelector('.cinder-video-thumbnail__fallback'),
      HTMLElement,
    );
    expect(glyph.querySelector('svg')?.getAttribute('class')).toContain('lucide-video-off');
    expect(glyph.getAttribute('aria-hidden')).toBe('true');
    // The wrapper still carries the name.
    expect(wrapper.getAttribute('role')).toBe('img');
    expect(wrapper.getAttribute('aria-label')).toBe(LABEL);
  });

  test('a load error replaces the video with the glyph', async () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    await fireEvent(videoOf(container), new Event('error'));
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('.cinder-video-thumbnail__fallback svg')).not.toBeNull();
  });

  test('a fallback snippet renders in place of the video and the glyph', () => {
    const fallback = createRawSnippet(() => ({
      render: () => '<span data-probe="fallback">Clip missing</span>',
    }));
    const { container } = render(VideoThumbnail, {
      src: 'javascript:alert(1)',
      label: LABEL,
      fallback,
    });
    expect(container.querySelector('video')).toBeNull();
    expect(container.querySelector('[data-probe="fallback"]')?.textContent).toBe('Clip missing');
    expect(container.querySelector('.cinder-video-thumbnail__fallback')).toBeNull();
    expect(wrapperOf(container).getAttribute('role')).toBe('img');
  });

  test('a decorative unavailable thumbnail stays hidden from assistive technology', () => {
    const { container } = render(VideoThumbnail, { src: 'javascript:alert(1)', label: '' });
    const wrapper = wrapperOf(container);
    expect(wrapper.hasAttribute('role')).toBe(false);
    expect(wrapper.getAttribute('aria-hidden')).toBe('true');
  });

  test('a fallback snippet is ignored while the video is available', () => {
    const fallback = createRawSnippet(() => ({ render: () => '<span data-probe="x"></span>' }));
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL, fallback });
    expect(container.querySelector('[data-probe="x"]')).toBeNull();
    expect(container.querySelector('video')).not.toBeNull();
  });
});

describe('VideoThumbnail touch and the preview host', () => {
  /** A thumbnail mounted by hand inside `parent`, which `cleanup` does not know about. */
  function mountInside(parent: HTMLElement) {
    document.body.append(parent);
    const instance = mount(VideoThumbnail, {
      target: parent,
      props: { src: SOURCE, label: LABEL, previewOnHover: true },
    });
    mounted.push(instance);
    flushSync();
    return recordPlayback(videoOf(parent));
  }

  function pointer(type: string, pointerType: string): Event {
    return new PointerEvent(type, { pointerType });
  }

  function renderPreviewing() {
    const { container } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      previewOnHover: true,
    });
    return { calls: recordPlayback(videoOf(container)), root: wrapperOf(container) };
  }

  test.each(['a', 'button'])('touch and its resulting focus do not play inside %s', async (tag) => {
    const host = document.createElement(tag);
    if (tag === 'a') host.setAttribute('href', '/recordings/intro');
    const calls = mountInside(host);
    try {
      await fireEvent(host, pointer('pointerenter', 'touch'));
      await fireEvent(host, pointer('pointerdown', 'touch'));
      await fireEvent(host, new FocusEvent('focusin'));
      await fireEvent(host, new FocusEvent('focusout'));
      expect(calls).toEqual([]);

      await fireEvent(document.body, new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      await fireEvent(host, new FocusEvent('focusin'));
      expect(calls).toEqual(['play']);
    } finally {
      host.remove();
    }
  });

  test.each(['mouse', 'pen'])('a %s pointer starts the preview', async (pointerType) => {
    const { calls, root } = renderPreviewing();
    await fireEvent(root, pointer('pointerenter', pointerType));
    expect(calls).toEqual(['play']);
  });

  test('a touch pointer leaving does not stop a preview that focus keeps going', async () => {
    const { calls, root } = renderPreviewing();
    await fireEvent(root, new Event('focusin'));
    await fireEvent(root, pointer('pointerleave', 'touch'));
    expect(calls).toEqual(['play']);
  });

  test.each([
    ['a link', 'a'],
    ['a button', 'button'],
  ])('inside %s the link or button is the host', async (_name, tag) => {
    const host = document.createElement(tag);
    if (tag === 'a') host.setAttribute('href', '/recordings/intro');
    const calls = mountInside(host);
    try {
      await fireEvent(host, new Event('focusin'));
      expect(calls).toEqual(['play']);
      await fireEvent(host, new FocusEvent('focusout', { relatedTarget: null }));
      expect(calls).toEqual(['play', 'pause']);
      await fireEvent(host, new Event('pointerenter'));
      expect(calls).toEqual(['play', 'pause', 'play']);
    } finally {
      host.remove();
    }
  });

  test('an anchor without an href is not a host', async () => {
    const anchor = document.createElement('a');
    const calls = mountInside(anchor);
    try {
      await fireEvent(anchor, new Event('focusin'));
      expect(calls).toEqual([]);
    } finally {
      anchor.remove();
    }
  });
});

describe('VideoThumbnail pointer and focus together', () => {
  function renderPreviewing() {
    const { container } = render(VideoThumbnail, {
      src: SOURCE,
      label: LABEL,
      previewOnHover: true,
    });
    return { calls: recordPlayback(videoOf(container)), root: wrapperOf(container) };
  }

  test('the pointer leaving keeps the preview going while focus is inside', async () => {
    const { calls, root } = renderPreviewing();
    await fireEvent(root, new Event('focusin'));
    await fireEvent(root, new Event('pointerenter'));
    await fireEvent(root, new Event('pointerleave'));
    expect(calls).toEqual(['play', 'play']);
    await fireEvent(root, new FocusEvent('focusout', { relatedTarget: null }));
    expect(calls).toEqual(['play', 'play', 'pause']);
  });

  test('focus leaving keeps the preview going while the pointer is inside', async () => {
    const { calls, root } = renderPreviewing();
    await fireEvent(root, new Event('pointerenter'));
    await fireEvent(root, new Event('focusin'));
    await fireEvent(root, new FocusEvent('focusout', { relatedTarget: null }));
    expect(calls).toEqual(['play', 'play']);
    await fireEvent(root, new Event('pointerleave'));
    expect(calls).toEqual(['play', 'play', 'pause']);
  });
});

describe('VideoThumbnail reads as a video with a stable frame', () => {
  test('the ratio defaults to 16 / 9 so the frame has a height before the video loads', () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    expect(wrapperOf(container).style.aspectRatio).toBe('16 / 9');
  });

  test('a passed ratio still wins over the default', () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL, ratio: '4 / 3' });
    expect(wrapperOf(container).style.aspectRatio).toBe('4 / 3');
  });

  test('a playable thumbnail draws a decorative play mark, and playGlyph={false} removes it', () => {
    const shown = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    const mark = shown.container.querySelector('.cinder-video-thumbnail__play');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    shown.unmount();
    const hidden = render(VideoThumbnail, { src: SOURCE, label: LABEL, playGlyph: false });
    expect(hidden.container.querySelector('.cinder-video-thumbnail__play')).toBeNull();
  });

  test('an unavailable thumbnail draws no play mark, since there is nothing to play', () => {
    const { container } = render(VideoThumbnail, { src: 'javascript:alert(1)', label: LABEL });
    expect(container.querySelector('.cinder-video-thumbnail__play')).toBeNull();
  });

  test('the mark steps aside while a preview plays and returns when it pauses', async () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL });
    const media = videoOf(container);
    await fireEvent(media, new Event('play'));
    expect(
      container.querySelector('.cinder-video-thumbnail__play')?.hasAttribute('data-cinder-playing'),
    ).toBe(true);
    await fireEvent(media, new Event('pause'));
    expect(
      container.querySelector('.cinder-video-thumbnail__play')?.hasAttribute('data-cinder-playing'),
    ).toBe(false);
  });

  test('a duration shows in the corner as decoration', () => {
    const { container } = render(VideoThumbnail, { src: SOURCE, label: LABEL, duration: '3:20' });
    const badge = container.querySelector('.cinder-video-thumbnail__duration');
    expect(badge?.textContent).toBe('3:20');
    expect(badge?.getAttribute('aria-hidden')).toBe('true');
  });

  test('the frame has an edge so a dark corner does not dissolve into the page', async () => {
    const css = await Bun.file(new URL('./video-thumbnail.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-video-thumbnail \{[^}]*outline: var\(--cinder-border-width\) solid var\(--cinder-border-muted\);[^}]*outline-offset: calc\(-1 \* var\(--cinder-border-width\)\);/s,
    );
  });

  test('the play mark grows on hover of the thumbnail or of the card link over it', async () => {
    const css = await Bun.file(new URL('./video-thumbnail.css', import.meta.url)).text();
    expect(css).toMatch(
      /@media \(hover: hover\) \{\s*\.cinder-video-thumbnail:hover \.cinder-video-thumbnail__play,\s*\.cinder-grid-list__item:has\(\.cinder-grid-list__link:hover\) \.cinder-video-thumbnail__play \{\s*scale: 1\.12;/,
    );
  });

  test('the frame is rounded by default, overridable by a card, and square where a card bleeds it to its edge', async () => {
    const css = await Bun.file(new URL('./video-thumbnail.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-video-thumbnail \{[^}]*border-radius: var\(--cinder-video-thumbnail-radius, var\(--cinder-radius-md\)\);/s,
    );
    expect(css).toMatch(
      /\.cinder-grid-list__item\[data-cinder-media-bleed\] \.cinder-video-thumbnail \{[^}]*border-radius: 0;/s,
    );
  });
});

describe('VideoThumbnail hover cue', () => {
  test('the picture edge steps up on hover, a cue that holds once the play mark is hidden', async () => {
    const css = await Bun.file(new URL('./video-thumbnail.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-video-thumbnail:hover,\s*\.cinder-grid-list__item:has\(\.cinder-grid-list__link:hover\) \.cinder-video-thumbnail \{\s*outline-color: var\(--cinder-border-control\);/,
    );
  });
});
