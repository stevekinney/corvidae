/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: VideoPlayer } = await import('./video-player.svelte');
const { default: AudioPlayer } = await import('../audio-player/audio-player.svelte');
const { default: ShareCard } =
  await import('@lostgradient/share-card/components/share-card/share-card.svelte');

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'fullscreenEnabled');
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(document, 'exitFullscreen');
});

const SOURCE = 'https://example.com/media/clip';
const LABEL = 'Sample clip';

function mediaElement(container: HTMLElement): HTMLMediaElement {
  return requiredInstance(container.querySelector('video, audio'), HTMLMediaElement);
}

/** The play, pause, and replay button: the player also renders mute and full-screen toggles. */
function primaryButton(container: HTMLElement): HTMLButtonElement {
  return requiredInstance(
    container.querySelector('.cinder-media-controls__button'),
    HTMLButtonElement,
  );
}

async function loadDuration(media: HTMLMediaElement, duration: number, currentTime: number) {
  Object.defineProperty(media, 'duration', { configurable: true, value: duration });
  Object.defineProperty(media, 'currentTime', {
    configurable: true,
    writable: true,
    value: currentTime,
  });
  await fireEvent(media, new Event('loadedmetadata'));
}

describe('VideoPlayer', () => {
  test('caption choice follows its track through reordering and becomes Off when removed', async () => {
    const english = {
      src: '/en.vtt',
      kind: 'captions' as const,
      srclang: 'en',
      label: 'English',
      default: true,
    };
    const spanish = { src: '/es.vtt', kind: 'subtitles' as const, srclang: 'es', label: 'Spanish' };
    const { getByLabelText, rerender } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      tracks: [english, spanish],
    });
    const select = getByLabelText('Captions') as HTMLSelectElement;
    await fireEvent.change(select, { target: { value: '1' } });
    await rerender({ tracks: [spanish, english] });
    expect(select.value).toBe('0');
    await rerender({ tracks: [english] });
    expect(select.value).toBe('-1');
  });
  test('level changes independently of mute and captions are optional', async () => {
    const { container, getByRole, queryByLabelText } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
    });
    const media = mediaElement(container);
    const level = getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
    await fireEvent.input(level, { target: { value: '0.4' } });
    expect(media.volume).toBe(0.4);
    await fireEvent.click(getByRole('button', { name: 'Mute' }));
    expect(media.muted).toBe(true);
    expect(media.volume).toBe(0.4);
    expect(queryByLabelText('Captions')).toBeNull();
    expect(container.querySelector('[aria-label="Picture in picture"]')).toBeNull();
  });

  test('renders native tracks and only the first default', () => {
    const { container } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      tracks: [
        { src: '/english.vtt', kind: 'captions', srclang: 'en', label: 'English', default: true },
        { src: '/spanish.vtt', kind: 'subtitles', srclang: 'es', label: 'Spanish', default: true },
      ],
    });
    const tracks = container.querySelectorAll('track');
    expect(tracks).toHaveLength(2);
    expect(tracks[0]?.hasAttribute('default')).toBe(true);
    expect(tracks[1]?.hasAttribute('default')).toBe(false);
  });
  test('renders a labelled group with the native element and controls', () => {
    const { container, getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    expect(getByRole('group', { name: LABEL })).toBeTruthy();
    expect(mediaElement(container).getAttribute('src')).toBe(SOURCE);
    expect(mediaElement(container).hasAttribute('controls')).toBe(false);
    expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('paused');
  });

  test('passes the poster to the video element', () => {
    const { container } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      poster: 'https://example.com/p.jpg',
    });
    expect(container.querySelector('video')?.getAttribute('poster')).toBe(
      'https://example.com/p.jpg',
    );
  });

  test.each([
    'javascript:alert(1)',
    'data:text/html,unsupported',
    'file:///etc/passwd',
    'ftp://example.com/clip',
    '',
  ])('renders the unavailable state and never loads %p', (src) => {
    const { container, queryByRole } = render(VideoPlayer, { src, label: LABEL });
    expect(mediaElement(container).hasAttribute('src')).toBe(false);
    const button = primaryButton(container);
    expect(button.getAttribute('data-cinder-state')).toBe('unavailable');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(queryByRole('button', { name: 'Mute' })).toBeNull();
  });

  test.each(['https://example.com/clip', 'http://example.com/clip', 'blob:https://example.com/id'])(
    'loads %s',
    (src) => {
      const { container } = render(VideoPlayer, { src, label: LABEL });
      expect(mediaElement(container).getAttribute('src')).toBe(src);
      expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('paused');
    },
  );

  test('the play button calls play and the pause button calls pause', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    const calls: string[] = [];
    media.play = () => {
      calls.push('play');
      return Promise.resolve();
    };
    media.pause = () => {
      calls.push('pause');
    };
    await fireEvent.click(primaryButton(container));
    await fireEvent(media, new Event('play'));
    expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('playing');
    await fireEvent.click(primaryButton(container));
    expect(calls).toEqual(['play', 'pause']);
  });

  test('a rejected play call does not throw', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    mediaElement(container).play = () => Promise.reject(new Error('blocked'));
    await fireEvent.click(primaryButton(container));
    expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('paused');
  });

  test('exposes a seek slider once the duration is known and seeks the element', async () => {
    const { container, getByRole, queryByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
    });
    expect(queryByRole('slider', { name: `${LABEL} position` })).toBeNull();
    const media = mediaElement(container);
    await loadDuration(media, 200, 50);
    const slider = requiredInstance(
      getByRole('slider', { name: `${LABEL} position` }),
      HTMLInputElement,
    );
    expect(slider.valueAsNumber).toBeCloseTo(0.25);
    slider.value = '0.5';
    await fireEvent.input(slider);
    expect(media.currentTime).toBeCloseTo(100);
  });

  test('shows the elapsed and total time once the duration is known', async () => {
    const { container, getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    expect(container.querySelector('.cinder-media-controls__time')).toBeNull();
    const media = mediaElement(container);
    await loadDuration(media, 3725, 65);
    expect(container.querySelector('.cinder-media-controls__time')?.textContent).toBe(
      '1:05 / 1:02:05',
    );
    expect(getByRole('slider', { name: `${LABEL} position` }).getAttribute('aria-valuetext')).toBe(
      '1:05 of 1:02:05',
    );
  });

  test('the arrow keys move the position five seconds', async () => {
    const { container, getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await loadDuration(media, 200, 50);
    await fireEvent.keyDown(getByRole('slider', { name: `${LABEL} position` }), {
      key: 'ArrowRight',
    });
    expect(media.currentTime).toBeCloseTo(55);
    await fireEvent.keyDown(getByRole('slider', { name: `${LABEL} position` }), {
      key: 'ArrowLeft',
    });
    expect(media.currentTime).toBeCloseTo(50);
  });

  test('the mute toggle mutes the element and follows its volumechange event', async () => {
    const { container, getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    const mute = getByRole('button', { name: 'Mute' });
    expect(mute.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(mute);
    expect(media.muted).toBe(true);
    await fireEvent(media, new Event('volumechange'));
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(mute);
    expect(media.muted).toBe(false);
    await fireEvent(media, new Event('volumechange'));
    expect(mute.getAttribute('aria-pressed')).toBe('false');
  });

  test('hides the full-screen toggle where the document cannot go full screen', () => {
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: false });
    const { queryByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    expect(queryByRole('button', { name: 'Full screen' })).toBeNull();
  });

  test('the full-screen toggle takes the whole player full screen and back', async () => {
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    let fullscreenElement: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => fullscreenElement,
    });
    const exits: string[] = [];
    Object.defineProperty(document, 'exitFullscreen', {
      configurable: true,
      value: () => {
        exits.push('exit');
        return Promise.resolve();
      },
    });
    const { getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const group = getByRole('group', { name: LABEL });
    const requested: Element[] = [];
    group.requestFullscreen = () => {
      requested.push(group);
      return Promise.resolve();
    };
    const toggle = getByRole('button', { name: 'Full screen' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(toggle);
    expect(requested).toEqual([group]);
    fullscreenElement = group;
    await fireEvent(document, new Event('fullscreenchange'));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(toggle);
    expect(exits).toEqual(['exit']);
    fullscreenElement = null;
    await fireEvent(document, new Event('fullscreenchange'));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  test('replay restarts a finished track', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    let plays = 0;
    media.play = () => {
      plays += 1;
      return Promise.resolve();
    };
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 9 });
    await fireEvent(media, new Event('ended'));
    const button = primaryButton(container);
    expect(button.getAttribute('data-cinder-state')).toBe('replay');
    await fireEvent.click(button);
    expect(media.currentTime).toBe(0);
    expect(plays).toBe(1);
  });

  test('shows loading while waiting and unavailable after a media error', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await fireEvent(media, new Event('waiting'));
    expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('loading');
    await fireEvent(media, new Event('canplay'));
    expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('paused');
    await fireEvent(media, new Event('error'));
    expect(primaryButton(container).getAttribute('data-cinder-state')).toBe('unavailable');
  });

  test('merges the custom class and forwards rest attributes', () => {
    const { getByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      class: 'custom',
      'data-testid': 'player',
    });
    const group = getByRole('group');
    expect(group.classList.contains('cinder-video-player')).toBe(true);
    expect(group.classList.contains('custom')).toBe(true);
    expect(group.getAttribute('data-testid')).toBe('player');
  });
});

/** The focusable controls inside `root`, in document (tab) order, by accessible name. */
function tabOrder(root: HTMLElement): string[] {
  return [...root.querySelectorAll<HTMLElement>('button, input')]
    .filter((element) => element.tabIndex >= 0)
    .map((element) => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '');
}

const MARKER = { time: 12, badge: '1', label: 'Comment 1 at 0:12' };

describe('VideoPlayer markers', () => {
  test('draws a marker named by its label, showing its badge, at its share of the track', async () => {
    const { container, getByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      markers: [MARKER],
    });
    await loadDuration(mediaElement(container), 48, 0);
    const markers = container.querySelectorAll('.cinder-video-player__marker');
    expect(markers).toHaveLength(1);
    const marker = getByRole('button', { name: MARKER.label });
    expect(marker.textContent?.trim()).toBe('1');
    expect(marker.style.getPropertyValue('--_cinder-video-player-marker-position')).toBe('25%');
    expect(marker.closest('.cinder-media-controls__track')).not.toBeNull();
  });

  // COR-2826 design round: a marker click seeks to the marker's time, and the thumb then vanished
  // under the badge. The playhead is drawn after the markers, above them, taller than a badge, at
  // the same arithmetic, and takes no pointer, so the marker under it still takes a press.
  test('draws the position as a playhead above the markers, at the same share of the track', async () => {
    const { container } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      markers: [MARKER, { time: 33, badge: '2', label: 'Comment 2 at 0:33' }],
    });
    await loadDuration(mediaElement(container), 48, 12);
    const layer = requiredInstance(
      container.querySelector('.cinder-video-player__markers'),
      HTMLElement,
    );
    const playhead = requiredInstance(layer.lastElementChild, HTMLElement);
    expect(playhead.classList.contains('cinder-video-player__playhead')).toBe(true);
    expect(playhead.getAttribute('aria-hidden')).toBe('true');
    expect(playhead.style.getPropertyValue('--_cinder-video-player-marker-position')).toBe('25%');

    const css = await Bun.file(new URL('./video-player.css', import.meta.url)).text();
    const rule = /\.cinder-video-player__playhead \{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(rule).toContain('z-index: 1;');
    expect(rule).toContain('pointer-events: none;');
    expect(css).toMatch(
      /\.cinder-video-player__playhead:where[^{}]*\{\s*left: var\(--_cinder-video-player-marker-position\);/,
    );
    // Taller than the 20px badge.
    expect(rule).toContain('block-size: var(--cinder-space-6);');
    const marker = /\.cinder-video-player__marker \{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(marker).toContain('block-size: var(--cinder-space-5);');
    expect(marker).not.toContain('z-index');
  });

  // COR-2826 design round 3: the playhead sat on the slider's round thumb, which peeked out beside
  // it, and a player without markers drew only the thumb. Every player now draws the playhead once
  // the length is known, and the stylesheet hides the native thumb while it is drawn.
  test('draws the playhead without markers once the length is known, and none before', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    expect(container.querySelector('.cinder-video-player__playhead')).toBeNull();
    await loadDuration(mediaElement(container), 48, 24);
    const playhead = requiredInstance(
      container.querySelector('.cinder-video-player__playhead'),
      HTMLElement,
    );
    expect(playhead.closest('.cinder-media-controls__track')).not.toBeNull();
    expect(playhead.style.getPropertyValue('--_cinder-video-player-marker-position')).toBe('50%');
    expect(container.querySelector('.cinder-video-player__marker')).toBeNull();
  });

  test('hides the native thumb while the playhead shows, and rings the track on focus', async () => {
    const css = await Bun.file(new URL('./video-player.css', import.meta.url)).text();
    const flat = css.replaceAll(/\s+/gu, ' ');
    const scope =
      '.cinder-video-player .cinder-media-controls__track:has(.cinder-video-player__playhead) .cinder-media-controls__seek';
    for (const thumb of ['::-webkit-slider-thumb', '::-moz-range-thumb']) {
      const body = flat.split(`${scope}${thumb} {`)[1]?.split('}')[0] ?? '';
      expect(body.trim()).toBe('opacity: 0;');
    }
    const ring =
      flat
        .split(
          '.cinder-video-player .cinder-media-controls__track:has(.cinder-media-controls__seek:focus-visible) {',
        )[1]
        ?.split('}')[0] ?? '';
    expect(ring).toContain('var(--cinder-ring-color)');
    expect(ring).toContain('var(--cinder-ring-width)');
  });

  test('AudioPlayer still draws no playhead', async () => {
    const { container } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    await loadDuration(mediaElement(container), 48, 24);
    expect(container.querySelector('.cinder-video-player__playhead')).toBeNull();
    expect(container.querySelector('.cinder-media-controls__track')).toBeNull();
  });

  test('clicking a marker seeks to its time', async () => {
    const { container, getByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      markers: [MARKER],
    });
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    await fireEvent.click(getByRole('button', { name: MARKER.label }));
    expect(media.currentTime).toBe(12);
  });

  test('draws no marker before the length is known, nor one past the end', async () => {
    const { container, queryByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      markers: [MARKER, { time: 60, badge: '2', label: 'Comment 2 at 1:00' }],
    });
    expect(container.querySelector('.cinder-video-player__marker')).toBeNull();
    await loadDuration(mediaElement(container), 48, 0);
    expect(queryByRole('button', { name: MARKER.label })).not.toBeNull();
    expect(queryByRole('button', { name: 'Comment 2 at 1:00' })).toBeNull();
  });

  test('the tab order is the slider, the markers by time, play, back five seconds, then the rest', async () => {
    const { container, getByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      markers: [{ time: 30, badge: '2', label: 'Comment 2 at 0:30' }, MARKER],
    });
    await loadDuration(mediaElement(container), 48, 0);
    const order = tabOrder(getByRole('group', { name: LABEL }));
    expect(order.slice(0, 5)).toEqual([
      `${LABEL} position`,
      MARKER.label,
      'Comment 2 at 0:30',
      'Play or pause',
      'Back 5 seconds',
    ]);
    expect(order.slice(5)).toEqual(['Playback speed, normal', 'Volume', 'Mute']);
  });

  test('AudioPlayer keeps play before its seek slider', async () => {
    const { container, getByRole } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    await loadDuration(mediaElement(container), 48, 0);
    const order = tabOrder(getByRole('group', { name: LABEL }));
    expect(order.indexOf('Play or pause')).toBeLessThan(order.indexOf(`${LABEL} position`));
    expect(order.indexOf('Play or pause')).toBeGreaterThanOrEqual(0);
  });
});

// COR-2826 design round: on touch the track and the chapters took their 44px targets as layout
// space (98px from the video to Play at 375, chapter rows stepping 52px). The painted track and
// chapters keep their fine-pointer size and reach 44px through overhangs that take no space. The
// coarse media query cannot be evaluated here, so this pins the CSS;
// `video-player.playwright.ts` probes it at 375px under touch.
describe('VideoPlayer coarse-pointer layout', () => {
  const coarseBlocks = (css: string): string =>
    css
      .split('@media (any-pointer: coarse) {')
      .slice(1)
      .map((block) => block.slice(0, block.indexOf('\n  }\n')))
      .join('\n');

  test('the slider reaches 44px through a negative block margin, not a 44px track', async () => {
    const css = await Bun.file(new URL('../_internal/media-controls.css', import.meta.url)).text();
    const coarse = coarseBlocks(css);
    const seek =
      /\.cinder-media-controls__track \.cinder-media-controls__seek \{([^}]*)\}/u.exec(
        coarse,
      )?.[1] ?? '';
    expect(seek).toContain('block-size: var(--cinder-touch-target-min);');
    expect(seek).toContain(
      'margin-block: calc((var(--cinder-space-6) - var(--cinder-touch-target-min)) / 2);',
    );
    expect(coarse).not.toMatch(/\.cinder-media-controls__track \{[^}]*touch-target-min/u);
  });

  test('the player keeps its gap and each chapter keeps its painted height with a no-space hit area', async () => {
    const css = await Bun.file(new URL('./video-player.css', import.meta.url)).text();
    const coarse = coarseBlocks(css);
    expect(coarse).not.toMatch(/\.cinder-video-player \{[^}]*\bgap:/u);
    const chapter = /\.cinder-video-player__chapter \{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(chapter).toContain('min-block-size: var(--_cinder-painted-height-sm);');
    const hitArea = /\.cinder-video-player__chapter::after \{([^}]*)\}/u.exec(coarse)?.[1] ?? '';
    expect(hitArea).toContain('position: absolute;');
    expect(hitArea).toContain(
      'inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));',
    );
    // Wrapped chapter rows stand 44px apart, centre to centre, so their targets meet.
    expect(coarse).toContain(
      'row-gap: calc(var(--cinder-touch-target-min) - var(--_cinder-painted-height-sm));',
    );
  });
});

describe('VideoPlayer chapters', () => {
  const chapters = [
    { time: 0, title: 'Open board' },
    { time: 12, title: 'Add card' },
  ];

  test('lists each chapter as a button named by its start and title that seeks to it', async () => {
    const { container, getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL, chapters });
    const media = mediaElement(container);
    await loadDuration(media, 48, 30);
    const group = getByRole('group', { name: 'Chapters' });
    const buttons = [...group.querySelectorAll('button')];
    expect(buttons).toHaveLength(2);
    const addCard = getByRole('button', { name: '0:12 Add card' });
    expect(group.contains(addCard)).toBe(true);
    expect(buttons.some((button) => button.hasAttribute('aria-current'))).toBe(false);
    await fireEvent.click(addCard);
    expect(media.currentTime).toBe(12);
  });

  test('names the group by chaptersLabel', () => {
    const { getByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      chapters,
      chaptersLabel: 'Steps',
    });
    expect(getByRole('group', { name: 'Steps' })).toBeTruthy();
  });

  test('renders no chapter group without chapters', () => {
    const { queryByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    expect(queryByRole('group', { name: 'Chapters' })).toBeNull();
  });
});

describe('VideoPlayer back five seconds', () => {
  test('moves the position back five seconds, never before the start', async () => {
    const { container, getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await loadDuration(media, 48, 12);
    const back = getByRole('button', { name: 'Back 5 seconds' });
    await fireEvent.click(back);
    expect(media.currentTime).toBe(7);
    media.currentTime = 3;
    await fireEvent(media, new Event('timeupdate'));
    await fireEvent.click(back);
    expect(media.currentTime).toBe(0);
  });

  test('AudioPlayer and ShareCard render no back button', () => {
    const audio = render(AudioPlayer, { src: SOURCE, label: LABEL });
    expect(audio.queryByRole('button', { name: 'Back 5 seconds' })).toBeNull();
    audio.unmount();
    const share = render(ShareCard, { value: 'https://example.com/share/abc' });
    expect(share.queryByRole('button', { name: 'Back 5 seconds' })).toBeNull();
  });
});

describe('VideoPlayer playback speed', () => {
  test('a Dropdown of rates sets the playback rate and renames its trigger', async () => {
    const { container, getByRole, getAllByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
    });
    const media = mediaElement(container);
    const trigger = getByRole('button', { name: 'Playback speed, normal' });
    expect(trigger.textContent?.trim()).toBe('1x');
    expect(trigger.closest('.cinder-dropdown')).not.toBeNull();
    await fireEvent.click(trigger);
    const items = getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent?.trim())).toEqual(['0.5x', '1x', '1.5x', '2x']);
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
      'false',
    ]);
    await fireEvent.click(requiredInstance(items[0], HTMLElement));
    expect(media.playbackRate).toBe(0.5);
    const renamed = getByRole('button', { name: 'Playback speed, 0.5 times' });
    expect(renamed.textContent?.trim()).toBe('0.5x');
  });

  // COR-2826 design round: a ghost trigger read as part of "0:19 / 0:48". It rests on a soft face
  // at the small size, and as a Button-faced trigger it carries the 44px hit-target attribute.
  test('the speed trigger rests on a soft medium face, as tall as the controls beside it, with a 44px hit target', () => {
    const { getByRole } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const trigger = getByRole('button', { name: 'Playback speed, normal' });
    expect(trigger.classList.contains('button-variant-soft')).toBe(true);
    expect(trigger.classList.contains('button-variant-ghost')).toBe(false);
    expect(trigger.classList.contains('button-size-medium')).toBe(true);
    expect(trigger.dataset['cinderHitTarget']).toBe('44');
  });

  test('offers each positive, finite rate once', async () => {
    const { getByRole, getAllByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      playbackRates: [1, 1, -1, Number.NaN, 0, 2],
    });
    await fireEvent.click(getByRole('button', { name: 'Playback speed, normal' }));
    expect(getAllByRole('menuitemradio').map((item) => item.textContent?.trim())).toEqual([
      '1x',
      '2x',
    ]);
  });
});

describe('VideoPlayer bound currentTime', () => {
  /** Props whose `currentTime` is bound the way `bind:currentTime` binds it: a getter and a setter. */
  function boundProps(bound: number[], initial = 0) {
    let value = initial;
    return {
      src: SOURCE,
      label: LABEL,
      get currentTime() {
        return value;
      },
      set currentTime(next: number) {
        value = next;
        bound.push(next);
      },
    };
  }

  test('the bound value follows the element on timeupdate', async () => {
    const bound: number[] = [];
    const { container } = render(VideoPlayer, boundProps(bound));
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    media.currentTime = 9;
    await fireEvent(media, new Event('timeupdate'));
    expect(bound.at(-1)).toBe(9);
  });

  test('writing the value seeks, clamped to the length', async () => {
    const { container, rerender } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    await rerender({ currentTime: 20 });
    expect(media.currentTime).toBe(20);
    await rerender({ currentTime: 99 });
    expect(media.currentTime).toBe(48);
  });

  test('a value bound before the metadata loads is held, then applied once it does', async () => {
    const bound: number[] = [];
    const { container } = render(VideoPlayer, boundProps(bound, 20));
    const media = mediaElement(container);
    // A position the element reports before its length is known does not overwrite the held one.
    await fireEvent(media, new Event('timeupdate'));
    expect(bound).toEqual([]);
    Object.defineProperty(media, 'duration', { configurable: true, value: 48 });
    await fireEvent(media, new Event('loadedmetadata'));
    expect(media.currentTime).toBe(20);
    expect(bound.at(-1)).toBe(20);
  });

  test('a value written before the metadata loads is applied once it does', async () => {
    const { container, rerender } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await rerender({ currentTime: 20 });
    Object.defineProperty(media, 'duration', { configurable: true, value: 48 });
    await fireEvent(media, new Event('loadedmetadata'));
    expect(media.currentTime).toBe(20);
  });

  test('the actions snippet is the last of the controls row and receives the position', async () => {
    // A snippet's argument is a getter Svelte keeps current; holding it reads the live position.
    let received: (() => { currentTime: number }) | undefined;
    const actions = createRawSnippet((context: () => { currentTime: number }) => {
      received = context;
      return { render: () => `<button type="button" data-testid="comment">Comment</button>` };
    });
    const { container, getByTestId } = render(VideoPlayer, { src: SOURCE, label: LABEL, actions });
    const media = mediaElement(container);
    await loadDuration(media, 48, 19);
    const row = requiredInstance(
      container.querySelector('.cinder-media-controls__row'),
      HTMLElement,
    );
    expect(row.lastElementChild).toBe(getByTestId('comment'));
    expect(received?.().currentTime).toBe(19);
  });

  test('an unavailable source draws no actions: a time-anchored action on nothing playable is dead', () => {
    const actions = createRawSnippet(() => ({
      render: () => `<button type="button" data-testid="comment">Comment</button>`,
    }));
    const { queryByTestId } = render(VideoPlayer, {
      src: 'data:text/html,unsupported',
      label: LABEL,
      actions,
    });
    expect(queryByTestId('comment')).toBeNull();
  });
});

describe('VideoPlayer posterTime', () => {
  /** Props whose `currentTime` is bound the way `bind:currentTime` binds it: a getter and a setter. */
  function boundProps(bound: number[], initial: number, extra: Record<string, unknown>) {
    let value = initial;
    return {
      src: SOURCE,
      label: LABEL,
      ...extra,
      get currentTime() {
        return value;
      },
      set currentTime(next: number) {
        value = next;
        bound.push(next);
      },
    };
  }

  /** Records the element's position at each `play()` call. */
  function recordPlayPositions(media: HTMLMediaElement): number[] {
    const positions: number[] = [];
    media.play = () => {
      positions.push(media.currentTime);
      return Promise.resolve();
    };
    return positions;
  }

  test('seeks to the poster time once the metadata loads, with no poster image', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL, posterTime: 3 });
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(3);
  });

  test('clamps the poster time to the length', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL, posterTime: 99 });
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(48);
  });

  test('the poster frame moves neither the bound value nor the seek track', async () => {
    const bound: number[] = [];
    const { container, getByRole } = render(VideoPlayer, boundProps(bound, 0, { posterTime: 3 }));
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    // The browser reports the seek it was asked for.
    await fireEvent(media, new Event('timeupdate'));
    await fireEvent(media, new Event('seeked'));
    expect(media.currentTime).toBe(3);
    expect(bound).toEqual([0]);
    const slider = requiredInstance(
      getByRole('slider', { name: `${LABEL} position` }),
      HTMLInputElement,
    );
    expect(slider.valueAsNumber).toBe(0);
    expect(container.querySelector('.cinder-media-controls__time')?.textContent).toBe(
      '0:00 / 0:48',
    );
  });

  test('the first play starts at the bound position, not at the poster time', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL, posterTime: 3 });
    const media = mediaElement(container);
    const positions = recordPlayPositions(media);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(3);
    await fireEvent.click(primaryButton(container));
    expect(positions).toEqual([0]);
  });

  test('the first play starts at a bound position other than zero', async () => {
    const bound: number[] = [];
    const { container } = render(VideoPlayer, boundProps(bound, 10, { posterTime: 3 }));
    const media = mediaElement(container);
    const positions = recordPlayPositions(media);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(3);
    await fireEvent.click(primaryButton(container));
    expect(positions).toEqual([10]);
  });

  test('a play from outside the controls leaves the poster frame, so the position follows again', async () => {
    const bound: number[] = [];
    const { container } = render(VideoPlayer, boundProps(bound, 0, { posterTime: 3 }));
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(3);
    // A media key or picture in picture plays the element with no click on the play button.
    await fireEvent(media, new Event('play'));
    expect(media.currentTime).toBe(0);
    media.currentTime = 4;
    await fireEvent(media, new Event('timeupdate'));
    expect(bound.at(-1)).toBe(4);
  });

  test('a seek from the track leaves the poster frame and plays from where it lands', async () => {
    const { container, getByRole } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      posterTime: 3,
    });
    const media = mediaElement(container);
    const positions = recordPlayPositions(media);
    await loadDuration(media, 48, 0);
    const slider = requiredInstance(
      getByRole('slider', { name: `${LABEL} position` }),
      HTMLInputElement,
    );
    slider.value = '0.5';
    await fireEvent.input(slider);
    expect(media.currentTime).toBeCloseTo(24);
    await fireEvent.click(primaryButton(container));
    expect(positions).toEqual([24]);
  });

  test('the poster image wins: with both set, no seek happens', async () => {
    const { container } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      poster: 'https://example.com/p.jpg',
      posterTime: 3,
    });
    const media = mediaElement(container);
    const positions = recordPlayPositions(media);
    await loadDuration(media, 48, 0);
    expect(media.getAttribute('poster')).toBe('https://example.com/p.jpg');
    expect(media.currentTime).toBe(0);
    await fireEvent.click(primaryButton(container));
    expect(positions).toEqual([0]);
  });

  test('without a poster time the player does not seek on load', async () => {
    const { container } = render(VideoPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(0);
  });

  test('a new source shows its own poster frame once its metadata loads', async () => {
    const { container, rerender } = render(VideoPlayer, {
      src: SOURCE,
      label: LABEL,
      posterTime: 3,
    });
    const media = mediaElement(container);
    await loadDuration(media, 48, 0);
    await fireEvent.click(primaryButton(container));
    await fireEvent(media, new Event('play'));
    await fireEvent(media, new Event('pause'));
    await rerender({ src: 'https://example.com/media/other' });
    await loadDuration(media, 30, 0);
    expect(media.currentTime).toBe(3);
  });

  // The poster-frame flag is cleared by the source reset. A player still parked on the frame, with
  // Play never pressed, must follow the element again the moment its source changes.
  test('a source change while parked on the poster frame clears it, then rests on the new one', async () => {
    const bound: number[] = [];
    const { container, rerender } = render(VideoPlayer, boundProps(bound, 0, { posterTime: 3 }));
    const media = mediaElement(container);
    const positions = recordPlayPositions(media);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(3);

    await rerender({ src: 'https://example.com/media/other' });
    // Before the new metadata the element reports a real position, which the player follows
    // because it no longer rests on the old poster frame.
    media.currentTime = 7;
    await fireEvent(media, new Event('timeupdate'));
    expect(bound.at(-1)).toBe(7);

    // The new source brings its own poster frame, again without moving the held position.
    bound.length = 0;
    await loadDuration(media, 30, 0);
    expect(media.currentTime).toBe(3);
    await fireEvent(media, new Event('timeupdate'));
    expect(bound).toEqual([0]);
    await fireEvent.click(primaryButton(container));
    expect(positions).toEqual([0]);
  });

  describe('while parked on the poster frame', () => {
    const MARKER = { time: 20, badge: '1', label: 'Comment 1 at 0:20' };

    function trackPosition(container: HTMLElement): number {
      return requiredInstance(container.querySelector('input[type="range"]'), HTMLInputElement)
        .valueAsNumber;
    }

    function timeText(container: HTMLElement): string | null | undefined {
      return container.querySelector('.cinder-media-controls__time')?.textContent;
    }

    test('back 5 seconds steps back from the held position, not from the poster frame', async () => {
      const bound: number[] = [];
      const { container, getByRole } = render(
        VideoPlayer,
        boundProps(bound, 12, { posterTime: 30 }),
      );
      const media = mediaElement(container);
      const positions = recordPlayPositions(media);
      await loadDuration(media, 48, 0);
      expect(media.currentTime).toBe(30);
      await fireEvent.click(getByRole('button', { name: 'Back 5 seconds' }));
      expect(media.currentTime).toBe(7);
      expect(bound.at(-1)).toBe(7);
      expect(trackPosition(container)).toBeCloseTo(7 / 48);
      expect(timeText(container)).toBe('0:07 / 0:48');
      // The player has left the poster frame, so the element's own position is followed again.
      media.currentTime = 8;
      await fireEvent(media, new Event('timeupdate'));
      expect(bound.at(-1)).toBe(8);
      await fireEvent.click(primaryButton(container));
      expect(positions).toEqual([8]);
    });

    test('back 5 seconds from the default position stays at the start, in step with the track', async () => {
      const bound: number[] = [];
      const { container, getByRole } = render(VideoPlayer, boundProps(bound, 0, { posterTime: 3 }));
      const media = mediaElement(container);
      const positions = recordPlayPositions(media);
      await loadDuration(media, 48, 0);
      expect(media.currentTime).toBe(3);
      await fireEvent.click(getByRole('button', { name: 'Back 5 seconds' }));
      expect(media.currentTime).toBe(0);
      expect(bound.at(-1)).toBe(0);
      expect(trackPosition(container)).toBe(0);
      expect(timeText(container)).toBe('0:00 / 0:48');
      await fireEvent.click(primaryButton(container));
      expect(positions).toEqual([0]);
    });

    test('a marker press moves to the marker, and the bound value and track follow', async () => {
      const bound: number[] = [];
      const { container, getByRole } = render(
        VideoPlayer,
        boundProps(bound, 0, { posterTime: 3, markers: [MARKER] }),
      );
      const media = mediaElement(container);
      await loadDuration(media, 48, 0);
      expect(media.currentTime).toBe(3);
      await fireEvent.click(getByRole('button', { name: MARKER.label }));
      expect(media.currentTime).toBe(20);
      expect(bound.at(-1)).toBe(20);
      expect(trackPosition(container)).toBeCloseTo(20 / 48);
      expect(timeText(container)).toBe('0:20 / 0:48');
    });

    test('writing the bound value moves there, and the track and the element agree', async () => {
      const bound: number[] = [];
      const { container, rerender } = render(VideoPlayer, boundProps(bound, 0, { posterTime: 3 }));
      const media = mediaElement(container);
      const positions = recordPlayPositions(media);
      await loadDuration(media, 48, 0);
      expect(media.currentTime).toBe(3);
      await rerender({ currentTime: 20 });
      expect(media.currentTime).toBe(20);
      expect(bound.at(-1)).toBe(20);
      expect(trackPosition(container)).toBeCloseTo(20 / 48);
      expect(timeText(container)).toBe('0:20 / 0:48');
      // Parked no longer: the element's position moves the bound value again.
      media.currentTime = 21;
      await fireEvent(media, new Event('timeupdate'));
      expect(bound.at(-1)).toBe(21);
      expect(timeText(container)).toBe('0:21 / 0:48');
      await fireEvent.click(primaryButton(container));
      expect(positions).toEqual([21]);
    });
  });

  // A poster time that is not a position inside the video is ignored: the element stays where it
  // is, and the first play starts from `currentTime` as it would without one.
  test.each([
    ['negative', -2],
    ['NaN', Number.NaN],
    ['positive infinite', Number.POSITIVE_INFINITY],
    ['negative infinite', Number.NEGATIVE_INFINITY],
  ])('a %s poster time is ignored', async (_name, posterTime) => {
    const bound: number[] = [];
    const { container } = render(VideoPlayer, boundProps(bound, 0, { posterTime }));
    const media = mediaElement(container);
    const positions = recordPlayPositions(media);
    await loadDuration(media, 48, 0);
    expect(media.currentTime).toBe(0);
    // Not parked on a frame, so the element's reported position is followed.
    media.currentTime = 5;
    await fireEvent(media, new Event('timeupdate'));
    expect(bound.at(-1)).toBe(5);
    media.currentTime = 0;
    await fireEvent.click(primaryButton(container));
    expect(positions).toEqual([0]);
  });
});

describe('VideoPlayer unavailable frame and size cap', () => {
  test('an unavailable source says so inside a frame, with the label, instead of an empty box', async () => {
    const { container } = render(VideoPlayer, { src: 'data:text/html,unsupported', label: LABEL });
    const notice = container.querySelector('.cinder-video-player__unavailable');
    // Words for the viewer, not advice for the developer who wired the source.
    expect(notice?.textContent).toContain(`${LABEL} isn’t available right now`);
    expect(notice?.textContent).not.toContain('Check the address');
    // One statement of the failure: the control strip under the frame draws nothing, so no lone
    // blocked glyph is left beside the frame's own.
    const css = await Bun.file(new URL('./video-player.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-video-player\[data-cinder-unavailable\] \.cinder-video-player__controls \{\s*display:\s*none/,
    );
    expect(notice?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    // The element stays so its accessible name and error state are unchanged.
    expect(mediaElement(container).getAttribute('aria-label')).toBe(LABEL);
  });

  test('the unavailable frame is sized to its message, not held to a 16:9 shape', async () => {
    const css = await Bun.file(new URL('./video-player.css', import.meta.url)).text();
    const rule = css.match(/\.cinder-video-player__unavailable \{([^}]*)\}/u)?.[1] ?? '';
    expect(rule).toContain('min-block-size: 10rem;');
    expect(rule).not.toContain('aspect-ratio');
  });

  test('a playable source draws no unavailable frame', () => {
    const { container } = render(VideoPlayer, { src: 'https://example.com/clip', label: LABEL });
    expect(container.querySelector('.cinder-video-player__unavailable')).toBeNull();
  });

  test('the picture is capped in height, the empty frame is hidden-element backed, and full screen lifts the cap', async () => {
    const css = await Bun.file(new URL('./video-player.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-video-player__media \{[^}]*max-block-size: 36rem;/u);
    expect(css).toMatch(
      /\.cinder-video-player\[data-cinder-unavailable\] \.cinder-video-player__media \{[^}]*display: none;/u,
    );
    expect(css).toMatch(
      /\.cinder-video-player:fullscreen \.cinder-video-player__media \{[^}]*max-block-size: none;/u,
    );
  });
});
