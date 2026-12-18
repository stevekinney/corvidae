import type { HTMLAttributes } from 'svelte/elements';

import type { RejectedFile } from '@lostgradient/file-upload/components/file-upload/file-upload.types.ts';

/** Props for the DropZone component. */
export type DropZoneProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-drop-zone`. */
  class?: string;
  /**
   * Called with the files a drop, or a paste when `paste` is set, delivered and `accept` allows.
   * It is not called when none of them are allowed.
   */
  onFiles: (files: File[]) => void;
  /** Native `accept` filter, as on `FileUpload`: extensions, media types and `type/*` patterns. Any file is taken when omitted. */
  accept?: string;
  /**
   * Called with the files `accept` refuses, from a drop or a paste, each with `FileUpload`'s
   * `wrong-type` reason and a message that names the file. It is not called when every file is
   * allowed, and not for a drop a nested target already took or a paste into a text field.
   */
  onReject?: (files: RejectedFile[]) => void;
  /** Words the overlay shows while a file is dragged over the window. @default 'Drop files to add them' */
  label?: string;
  /**
   * Turns the zone off: it attaches no listeners, so no overlay appears and nothing is delivered
   * or rejected. Set it while a modal dialog is open. @default false
   */
  disabled?: boolean;
  /** Also takes files pasted from the clipboard, unless focus is in an `input`, a `textarea` or an editable element. @default false */
  paste?: boolean;
};
