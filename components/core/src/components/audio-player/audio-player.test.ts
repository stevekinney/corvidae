/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: AudioPlayer } = await import('./audio-player.svelte');

afterEach(() => {
  cleanup();
});

const SOURCE = 'https://example.com/media/clip';
const LABEL = 'Sample clip';

function mediaElement(container: HTMLElement): HTMLMediaElement {
  return requiredInstance(container.querySelector('audio'), HTMLMediaElement);
}

describe('AudioPlayer', () => {
  test('renders a labelled group with the native element and controls', () => {
    const { container, getByRole } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    expect(getByRole('group', { name: LABEL })).toBeTruthy();
    expect(mediaElement(container).getAttribute('src')).toBe(SOURCE);
    expect(mediaElement(container).hasAttribute('controls')).toBe(false);
    expect(getByRole('button').getAttribute('data-cinder-state')).toBe('paused');
  });

  test.each([
    'javascript:alert(1)',
    'data:text/html,unsupported',
    'file:///etc/passwd',
    'ftp://example.com/clip',
    '',
  ])('renders the unavailable state and never loads %p', (src) => {
    const { container, getByRole } = render(AudioPlayer, { src, label: LABEL });
    expect(mediaElement(container).hasAttribute('src')).toBe(false);
    const button = getByRole('button', { hidden: true });
    expect(button.getAttribute('data-cinder-state')).toBe('unavailable');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // The state names the player and gives a reason, not only the control's one word.
    expect(container.querySelector('.cinder-audio-player__unavailable')?.textContent).toContain(
      `${LABEL} isn’t available right now`,
    );
    // The layout holds still: the seek track stays, disabled, at the start.
    const seek = container.querySelector<HTMLInputElement>('.cinder-media-controls__seek');
    expect(seek?.getAttribute('aria-disabled')).toBe('true');
    expect(seek?.value).toBe('0');
  });

  test('a playable source shows no unavailable line', () => {
    const { container } = render(AudioPlayer, { src: 'https://example.com/clip', label: LABEL });
    expect(container.querySelector('.cinder-audio-player__unavailable')).toBeNull();
  });

  test.each(['https://example.com/clip', 'http://example.com/clip', 'blob:https://example.com/id'])(
    'loads %s',
    (src) => {
      const { container, getByRole } = render(AudioPlayer, { src, label: LABEL });
      expect(mediaElement(container).getAttribute('src')).toBe(src);
      expect(getByRole('button').getAttribute('data-cinder-state')).toBe('paused');
    },
  );

  test('the play button calls play and the pause button calls pause', async () => {
    const { container, getByRole } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    const calls: string[] = [];
    media.play = () => {
      calls.push('play');
      return Promise.resolve();
    };
    media.pause = () => {
      calls.push('pause');
    };
    await fireEvent.click(getByRole('button'));
    await fireEvent(media, new Event('play'));
    expect(getByRole('button').getAttribute('data-cinder-state')).toBe('playing');
    await fireEvent.click(getByRole('button'));
    expect(calls).toEqual(['play', 'pause']);
  });

  test('a rejected play call does not throw', async () => {
    const { container, getByRole } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    mediaElement(container).play = () => Promise.reject(new Error('blocked'));
    await fireEvent.click(getByRole('button'));
    expect(getByRole('button').getAttribute('data-cinder-state')).toBe('paused');
  });

  test('exposes a seek slider once the duration is known and seeks the element', async () => {
    const { container, getByRole, queryByRole } = render(AudioPlayer, {
      src: SOURCE,
      label: LABEL,
    });
    // The track is drawn from the first paint (at zero), so the player never collapses to a lone
    // button; the length arrives with the metadata.
    expect(queryByRole('slider')).not.toBeNull();
    const media = mediaElement(container);
    Object.defineProperty(media, 'duration', { configurable: true, value: 200 });
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 50 });
    await fireEvent(media, new Event('loadedmetadata'));
    const slider = requiredInstance(
      getByRole('slider', { name: `${LABEL} position` }),
      HTMLInputElement,
    );
    expect(slider.valueAsNumber).toBeCloseTo(0.25);
    slider.value = '0.5';
    await fireEvent.input(slider);
    expect(media.currentTime).toBeCloseTo(100);
  });

  test('shows the elapsed and total time once the duration is known, and no mute toggle', async () => {
    const { container, getByRole, queryByRole } = render(AudioPlayer, {
      src: SOURCE,
      label: LABEL,
    });
    expect(container.querySelector('.cinder-media-controls__time')).toBeNull();
    const media = mediaElement(container);
    Object.defineProperty(media, 'duration', { configurable: true, value: 200 });
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 50 });
    await fireEvent(media, new Event('loadedmetadata'));
    expect(container.querySelector('.cinder-media-controls__time')?.textContent).toBe(
      '0:50 / 3:20',
    );
    expect(getByRole('slider').getAttribute('aria-valuetext')).toBe('0:50 of 3:20');
    expect(queryByRole('button', { name: 'Mute' })).toBeNull();
  });

  test('replay restarts a finished track', async () => {
    const { container, getByRole } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    let plays = 0;
    media.play = () => {
      plays += 1;
      return Promise.resolve();
    };
    Object.defineProperty(media, 'currentTime', { configurable: true, writable: true, value: 9 });
    await fireEvent(media, new Event('ended'));
    const button = getByRole('button');
    expect(button.getAttribute('data-cinder-state')).toBe('replay');
    await fireEvent.click(button);
    expect(media.currentTime).toBe(0);
    expect(plays).toBe(1);
  });

  test('shows loading while waiting and unavailable after a media error', async () => {
    const { container, getByRole } = render(AudioPlayer, { src: SOURCE, label: LABEL });
    const media = mediaElement(container);
    await fireEvent(media, new Event('waiting'));
    expect(getByRole('button', { hidden: true }).getAttribute('data-cinder-state')).toBe('loading');
    await fireEvent(media, new Event('canplay'));
    expect(getByRole('button').getAttribute('data-cinder-state')).toBe('paused');
    await fireEvent(media, new Event('error'));
    expect(getByRole('button', { hidden: true }).getAttribute('data-cinder-state')).toBe(
      'unavailable',
    );
  });

  test('merges the custom class and forwards rest attributes', () => {
    const { getByRole } = render(AudioPlayer, {
      src: SOURCE,
      label: LABEL,
      class: 'custom',
      'data-testid': 'player',
    });
    const group = getByRole('group');
    expect(group.classList.contains('cinder-audio-player')).toBe(true);
    expect(group.classList.contains('custom')).toBe(true);
    expect(group.getAttribute('data-testid')).toBe('player');
  });
});

describe('AudioPlayer before metadata', () => {
  test('draws the seek track from the first paint, so the player is not a lone Play button', () => {
    const { container } = render(AudioPlayer, { src: 'https://example.com/clip', label: LABEL });
    expect(container.querySelector('.cinder-media-controls__seek')).not.toBeNull();
  });

  test('stops at a reading width and dims the slider of a failed source', async () => {
    const css = await Bun.file(new URL('./audio-player.css', import.meta.url)).text();
    expect(css).toContain('max-inline-size: min(100%, 40rem)');
    expect(css).toMatch(
      /\[data-cinder-unavailable\] \.cinder-media-controls__seek \{[^}]*opacity: 0\.4/,
    );
  });
});
