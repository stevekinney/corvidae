/**
 * The preview frame's side of the protocol: listen for the builder's messages, validate
 * each one, apply it to the frame's own document, and acknowledge it.
 *
 * A message that fails validation leaves the last-valid preview untouched and is
 * answered with a named error; a stale revision is ignored silently. The frame announces
 * `ready` on boot, so a reloaded frame (which starts with an empty variable map) asks the
 * builder to send the current state again.
 */

import { ThemePreviewApplier } from './theme-preview-applier.ts';
import { ChangeMarks, measureChange } from './theme-preview-change-marks.ts';
import {
  createAppliedMessage,
  createPickedMessage,
  createReadyMessage,
  createRejectedMessage,
  sameThemePreviewContext,
  THEME_PREVIEW_MESSAGE_TYPES,
  validateParentMessage,
  type ThemePreviewContext,
} from './theme-preview-message.ts';
import { startPickMode } from './theme-preview-pick.ts';
import { previewChange } from './theme-preview-properties.ts';
import { syncWebFontLinks } from './theme-web-fonts.ts';

export type ThemePreviewFrameOptions = {
  window: Window;
  allowedProperties: ReadonlySet<string>;
  /** A newly selected scene resolves once its examples are mounted. A visible scene is immediate. */
  onScene: (sceneId: string) => void | Promise<void>;
  /** Called with a named error whenever a message was rejected and the last-valid preview kept. */
  onError?: (code: string, detail: string) => void;
};

export type ThemePreviewFrame = {
  applier: ThemePreviewApplier;
  lastRevision: () => number;
  context: () => ThemePreviewContext | null;
  dispose: () => void;
};

function revisionOf(data: unknown): number | null {
  if (typeof data !== 'object' || data === null) return null;
  const revision = (data as { revision?: unknown }).revision;
  return typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
    ? revision
    : null;
}

/**
 * How tall the page is down to the end of its stage, the padding under it matching the one above.
 * The document's own height would never be less than the frame's.
 */
function stageHeight(view: Window): number | null {
  const stage = view.document.querySelector('main.stage');
  if (stage === null) return null;
  const box = stage.getBoundingClientRect();
  if (box.height <= 0) return null;
  return Math.ceil(box.height + 2 * (box.top + view.scrollY));
}

export function startThemePreviewFrame(options: ThemePreviewFrameOptions): ThemePreviewFrame {
  const { window: frameWindow } = options;
  const applier = new ThemePreviewApplier(frameWindow.document);
  const marks = new ChangeMarks(frameWindow.document);
  let lastRevision = -1;
  let disposed = false;
  let context: ThemePreviewContext | null = null;
  let lastSceneId: string | null = null;
  /** The values the frame shows, and how many places they changed when they arrived. */
  let shownValues: ReadonlyMap<string, string> | null = null;
  let shownChangedPlaces: number | null = null;
  let shownChanged: Element[] = [];
  const parent = frameWindow.parent === frameWindow ? null : frameWindow.parent;
  const origin = frameWindow.location.origin;

  const post = (message: unknown): void => {
    parent?.postMessage(message, origin);
  };
  const picking = startPickMode({
    document: frameWindow.document,
    allowed: options.allowedProperties,
    onPicked: (picked) => post(createPickedMessage(picked)),
    onCancel: () => post(createPickedMessage({ properties: [], description: '', cancelled: true })),
  });

  const onMessage = (event: MessageEvent): void => {
    // Only the embedding builder talks to the frame; anything else is not even answered.
    if (parent === null || event.source !== parent) return;
    const result = validateParentMessage(
      { source: event.source, origin: event.origin, data: event.data },
      {
        expectedSource: parent,
        expectedOrigin: origin,
        lastRevision,
        allowedProperties: options.allowedProperties,
      },
    );
    if (result.status === 'stale') return;
    if (result.status === 'rejected') {
      options.onError?.(result.error.code, result.error.message);
      post(createRejectedMessage({ revision: revisionOf(event.data), error: result.error }));
      return;
    }
    const message = result.message;
    if (message.type === THEME_PREVIEW_MESSAGE_TYPES.pick) {
      picking.set(message.active);
      return;
    }
    const apply = (): void => {
      if (message.type === THEME_PREVIEW_MESSAGE_TYPES.apply) {
        // The theme's Google fonts load beside its values (UX audit B9).
        syncWebFontLinks(frameWindow.document, message.fonts ?? []);
        applier.apply(message.context, message.properties);
      } else {
        applier.reset(message.context);
      }
    };
    // Only an edit is measured: the same view in the same context, with new values. A first
    // message, a new view or a light and dark switch changes everything, and says nothing about
    // what one token does. Nor does the message that first brings the theme in: the builder
    // opens the frame with no values, then sends the whole draft, which on a touch screen
    // also replaces the coarse-pointer sizes and was outlined and scrolled to on load.
    const stage = frameWindow.document.querySelector('main.stage');
    // Closing a palette or a typed value that was only previewed puts the theme back: no edit.
    const restores =
      message.type === THEME_PREVIEW_MESSAGE_TYPES.apply && message.restores === true;
    const measurable =
      stage !== null &&
      !restores &&
      context !== null &&
      applier.appliedNames().length > 0 &&
      lastSceneId === message.sceneId &&
      sameThemePreviewContext(context, message.context);
    // The builder previews a value as it is typed, then sends the same values again on Apply.
    // Those change nothing now: report what they changed when they arrived, and outline those
    // places again, since the outlines drawn while typing have faded by the time Apply is chosen.
    const values =
      message.type === THEME_PREVIEW_MESSAGE_TYPES.apply
        ? new Map(message.properties.map(({ name, value }) => [name, value]))
        : null;
    const change = previewChange(shownValues, values);
    let changedPlaces: number | null = null;
    // A whole theme changes nearly everything, so outlines would only cover it.
    if (!measurable || change === 'theme') {
      shownChanged = [];
      marks.clear();
      apply();
    } else if (change === 'unchanged') {
      apply();
      changedPlaces = shownChangedPlaces;
      shownChanged = shownChanged.filter((element) => element.isConnected);
      marks.show(shownChanged, message.context.motion !== 'default');
    } else {
      shownChanged = marks.show(
        measureChange(stage, apply, change),
        message.context.motion !== 'default',
      );
      changedPlaces = shownChanged.length;
    }
    shownValues = values;
    shownChangedPlaces = changedPlaces;
    lastRevision = message.revision;
    context = message.context;
    lastSceneId = message.sceneId;
    const shown = options.onScene(message.sceneId);
    const acknowledge = () => {
      if (disposed || lastRevision !== message.revision) return;
      const contentHeight = stageHeight(frameWindow);
      post(
        createAppliedMessage({
          revision: message.revision,
          context: message.context,
          sceneId: message.sceneId,
          propertyCount: applier.appliedNames().length,
          changedPlaces,
          ...(contentHeight === null ? {} : { contentHeight }),
        }),
      );
    };
    if (shown === undefined) acknowledge();
    else void shown.then(acknowledge);
  };

  frameWindow.addEventListener('message', onMessage);
  post(createReadyMessage());

  return {
    applier,
    lastRevision: () => lastRevision,
    context: () => context,
    dispose: () => {
      disposed = true;
      frameWindow.removeEventListener('message', onMessage);
      marks.clear();
      picking.dispose();
    },
  };
}
