/**
 * Reports each edit made in the editor as it lands, ahead of the debounced `onchange`. It travels
 * beside `EditorConfig` and `EditorAttachmentOptions` instead of on them, so it stays
 * package-internal: only a form control that wraps the editor has a use for it.
 */
export type DocumentEditHook = { ondocumentedit?: () => void };
