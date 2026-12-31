/**
 * The application fixtures in `fixtures/`, by component, that the editor's browser suite serves.
 * The shared fixture host serves them too, so its component sweep covers them.
 */
export const editorAppFixtureDeclarations = {
  'diff-review': ['assertion'],
  'diff-viewer': ['assertion'],
  'markdown-editor': ['assertion'],
  // The two `completion-open` states capture the `@` completion open at the caret, and at the
  // caret's inline end; the host reads the name from `?fixture=` (`markdown-editor-caret.svelte`).
  'markdown-editor-caret': ['assertion', 'completion-open', 'completion-open-inline-end'],
  'markdown-editor-template-placeholders': ['assertion'],
  // `states` captures what the first page cuts off: required, error, disabled, read-only and a
  // hidden toolbar.
  // `suppressed` shows the chosen toolbar buttons and a held-back image.
  // `sheet` is the field in a Modal, closed until its button opens it.
  'markdown-field': ['assertion', 'states', 'suppressed', 'sheet', 'loading', 'locked'],
  // Fields that ask for the caret as they mount, opened by the page's buttons.
  'markdown-field-caret': ['assertion'],
  'review-editor': ['assertion'],
  'review-editor-accessibility': ['assertion'],
  'review-editor-comments': ['assertion'],
  'review-editor-diff-comments': ['assertion'],
  'review-editor-malformed-front-matter': ['assertion'],
  'review-editor-readonly': ['assertion'],
  'review-editor-scroll': ['assertion'],
} as const satisfies Record<string, readonly string[]>;
