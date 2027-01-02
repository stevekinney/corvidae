import { seekToPosterFrame } from '@lostgradient/foundation/components/_internal/poster-frame.ts';

/** URL schemes a player may load. Everything else renders the unavailable state. */
const ALLOWED_MEDIA_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'http:', 'blob:']);

/**
 * Whether `src` resolves to a URL whose scheme is `https:`, `http:`, or `blob:`.
 * Relative sources resolve against the document's base URL, or on a server, which has no document,
 * against a stand-in: a page is served over HTTP, so its relative sources are playable and belong
 * in its HTML. A source that does not parse is not playable.
 */
export function isPlayableMediaSource(src: string | undefined): boolean {
  if (src === undefined || src.trim() === '') return false;
  try {
    const base = typeof document === 'undefined' ? 'http://localhost/' : document.baseURI;
    return ALLOWED_MEDIA_PROTOCOLS.has(new URL(src, base).protocol);
  } catch {
    return false;
  }
}

/**
 * Playback state shared by the audio and video players. The owning component
 * binds `element` to its native media element, spreads `handlers` onto it, and
 * renders `MediaControls` from the derived fields.
 */
export class MediaPlayerState {
  element = $state<HTMLMediaElement | null>(null);
  playing = $state(false);
  ended = $state(false);
  waiting = $state(false);
  currentTime = $state(0);
  duration = $state(Number.NaN);
  muted = $state(false);
  volume = $state(1);
  readonly playable: boolean;
  readonly unavailable: boolean;
  readonly progress: number | undefined;
  #erroredSource = $state<string | undefined>(undefined);
  // A position asked for before the length is known, applied once `loadedmetadata` fires.
  #pendingTime: number | undefined = undefined;
  // True while the element rests on its poster frame: the position the element reports is that
  // frame's, not the player's, so `#sync` leaves `currentTime` and `onTimeChange` alone.
  #atPosterFrame = false;
  readonly #getSource: () => string | undefined;
  readonly #onTimeChange: ((seconds: number) => void) | undefined;
  readonly #getPosterTime: (() => number | undefined) | undefined;

  /**
   * `onTimeChange` hears every position the element reports, except while a position asked for
   * before the length was known still waits to be applied, so the held position is not overwritten.
   *
   * `getPosterTime` names the second a poster frame is taken from. Once the length is known and
   * before any playback the element rests there while `currentTime` and `onTimeChange` keep the
   * position playback will start from; the first play, replay, or seek leaves the poster frame.
   */
  constructor(
    getSource: () => string | undefined,
    onTimeChange?: (seconds: number) => void,
    getPosterTime?: () => number | undefined,
  ) {
    this.#getSource = getSource;
    this.#onTimeChange = onTimeChange;
    this.#getPosterTime = getPosterTime;
    this.playable = $derived(isPlayableMediaSource(this.#getSource()));
    this.unavailable = $derived(!this.playable || this.#erroredSource === this.#getSource());
    this.progress = $derived(
      Number.isFinite(this.duration) && this.duration > 0
        ? Math.max(0, Math.min(1, this.currentTime / this.duration))
        : undefined,
    );
  }

  readonly handlers = {
    onplay: () => {
      // A play that did not come through `play` (a media key, picture in picture) still starts
      // from the held position and not from the poster frame.
      this.#leavePosterFrame();
      this.playing = true;
      this.ended = false;
    },
    onpause: () => {
      this.playing = false;
    },
    onended: () => {
      this.playing = false;
      this.ended = true;
    },
    onwaiting: () => {
      this.waiting = true;
    },
    onplaying: () => {
      this.waiting = false;
    },
    oncanplay: () => {
      this.waiting = false;
    },
    ontimeupdate: () => this.#sync(),
    ondurationchange: () => this.#sync(),
    onloadedmetadata: () => {
      this.#applyPendingTime();
      this.#sync();
      this.#restOnPosterFrame();
    },
    // Mute can change outside the controls (a browser menu, a script), so the element is the
    // source of truth and the toggle only asks it.
    onvolumechange: () => {
      if (this.element !== null) {
        this.muted = this.element.muted;
        this.volume = this.element.volume;
      }
    },
    onerror: () => {
      this.#erroredSource = this.#getSource();
      this.playing = false;
      this.waiting = false;
    },
  };

  #sync(): void {
    if (this.element === null) return;
    this.duration = this.element.duration;
    if (this.#atPosterFrame) return;
    this.currentTime = this.element.currentTime;
    if (this.#pendingTime === undefined) this.#onTimeChange?.(this.currentTime);
  }

  #restOnPosterFrame(): void {
    const posterTime = this.#getPosterTime?.();
    if (posterTime === undefined || this.element === null || this.unavailable || this.playing) {
      return;
    }
    this.#atPosterFrame = seekToPosterFrame(this.element, posterTime);
  }

  /** Puts the element back on the position the player holds, once the poster frame has shown. */
  #leavePosterFrame(): void {
    if (!this.#atPosterFrame) return;
    this.#atPosterFrame = false;
    if (this.element !== null) this.element.currentTime = this.currentTime;
  }

  #applyPendingTime(): void {
    const pending = this.#pendingTime;
    if (pending === undefined || this.element === null) return;
    const duration = this.element.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    this.#pendingTime = undefined;
    this.element.currentTime = Math.min(pending, duration);
  }

  /** Forget playback state when the source changes. */
  reset(): void {
    this.playing = false;
    this.ended = false;
    this.waiting = false;
    this.currentTime = 0;
    this.duration = Number.NaN;
    this.#pendingTime = undefined;
    this.#atPosterFrame = false;
  }

  play = (): void => {
    if (this.element === null || this.unavailable) return;
    this.#leavePosterFrame();
    // play() rejects when the browser blocks or aborts playback; the element's
    // own pause and error events already carry the resulting state.
    void this.element.play()?.catch(() => {});
  };

  pause = (): void => {
    this.element?.pause();
  };

  replay = (): void => {
    if (this.element === null || this.unavailable) return;
    this.#atPosterFrame = false;
    this.element.currentTime = 0;
    this.play();
  };

  toggleMute = (): void => {
    if (this.element === null || this.unavailable) return;
    this.element.muted = !this.element.muted;
  };

  seek = (fraction: number): void => {
    if (this.element === null || this.unavailable) return;
    if (!Number.isFinite(this.duration) || this.duration <= 0) return;
    this.#atPosterFrame = false;
    this.element.currentTime = fraction * this.duration;
    this.#sync();
  };

  /**
   * Moves to `seconds`, clamped to the length. Before the length is known the position is held
   * and applied once `loadedmetadata` fires.
   */
  seekTo = (seconds: number): void => {
    if (this.unavailable || !Number.isFinite(seconds)) return;
    const target = Math.max(0, seconds);
    if (this.element === null || !Number.isFinite(this.duration) || this.duration <= 0) {
      this.#pendingTime = target;
      return;
    }
    this.#atPosterFrame = false;
    this.element.currentTime = Math.min(target, this.duration);
    this.#sync();
  };
}
