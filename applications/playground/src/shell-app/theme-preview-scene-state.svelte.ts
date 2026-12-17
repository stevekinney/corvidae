import { EVERYTHING_PREVIEW_ID, resolvePreviewSelection } from './theme-preview-selection.ts';

/** What the preview frame is showing; the builder changes it over the message channel. */
export class ThemePreviewSceneState {
  id = $state(EVERYTHING_PREVIEW_ID);

  constructor(initialId?: string | null) {
    if (initialId != null && resolvePreviewSelection(initialId) !== undefined) this.id = initialId;
  }
}
