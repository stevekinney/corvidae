import {
  previewExampleComponent,
  previewExampleComponents,
  type PreviewExampleComponent,
} from './theme-preview-examples.ts';
import {
  THEME_PREVIEW_SCENES,
  themePreviewSceneById,
  type ThemePreviewScene,
} from './theme-preview-scenes.ts';

/**
 * What the preview shows, as one string id the builder keeps and sends to the frame:
 *
 * - `everything`: the kitchen sink, a dense sample of Cinder laid out as a product page. The
 *   builder opens on it, so a change lands somewhere in view whichever token it was.
 * - a scene id from `theme-preview-scenes.ts` (`forms/select-with-error`): the scenes the checks
 *   point at, so a finding can show its exact scene.
 * - `component:<name>` (`component:line-chart`): every example of one component.
 *
 * The frame resolves the id again on its side; an id that resolves to nothing falls back to
 * Everything rather than rendering anything the lists do not name.
 */

export const EVERYTHING_PREVIEW_ID = 'everything';
const COMPONENT_PREFIX = 'component:';

export type PreviewSelection =
  | { kind: 'everything'; id: string; title: string }
  | { kind: 'scene'; id: string; title: string; scene: ThemePreviewScene }
  | { kind: 'component'; id: string; title: string; component: PreviewExampleComponent };

export function componentPreviewId(name: string): string {
  return `${COMPONENT_PREFIX}${name}`;
}

export function resolvePreviewSelection(id: string): PreviewSelection | undefined {
  if (id === EVERYTHING_PREVIEW_ID) return { kind: 'everything', id, title: 'Everything' };
  if (id.startsWith(COMPONENT_PREFIX)) {
    const component = previewExampleComponent(id.slice(COMPONENT_PREFIX.length));
    return component === undefined
      ? undefined
      : { kind: 'component', id, title: component.label, component };
  }
  const scene = themePreviewSceneById(id);
  return scene === undefined ? undefined : { kind: 'scene', id, title: scene.title, scene };
}

/** The selection for an id, or Everything when the id names nothing. */
export function previewSelectionOrEverything(id: string | null | undefined): PreviewSelection {
  return (
    (id == null ? undefined : resolvePreviewSelection(id)) ??
    resolvePreviewSelection(EVERYTHING_PREVIEW_ID)!
  );
}

export const PREVIEW_GROUPS = {
  scenes: 'Scenes the checks use',
  components: 'Components',
} as const;

export type PreviewOption = { value: string; label: string; group?: string };

/** The picker's options: Everything first, then the checked scenes, then every component. */
export function previewOptions(): readonly PreviewOption[] {
  return [
    { value: EVERYTHING_PREVIEW_ID, label: 'Everything' },
    ...THEME_PREVIEW_SCENES.map((scene) => ({
      value: scene.id,
      label: scene.title,
      group: PREVIEW_GROUPS.scenes,
    })),
    ...previewExampleComponents().map((component) => ({
      value: componentPreviewId(component.name),
      label: component.label,
      group: PREVIEW_GROUPS.components,
    })),
  ];
}
