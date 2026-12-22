import { EVERYTHING_PREVIEW_ID, resolvePreviewSelection } from './theme-preview-selection.ts';

/** What the preview frame is showing; the builder changes it over the message channel. */
export class ThemePreviewSceneState {
  readonly id: string;
  shown = $state(false);
  readonly #ready = Promise.withResolvers<void>();

  constructor(initialId?: string | null) {
    this.id =
      initialId != null && resolvePreviewSelection(initialId) !== undefined
        ? initialId
        : EVERYTHING_PREVIEW_ID;
  }

  whenShown(): Promise<void> | undefined {
    return this.shown ? undefined : this.#ready.promise;
  }

  readonly show = () => {
    this.shown = true;
    this.#ready.resolve();
  };
}
