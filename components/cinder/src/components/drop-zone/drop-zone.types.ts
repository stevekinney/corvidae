import type { HTMLAttributes } from 'svelte/elements';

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
  /** Words the overlay shows while a file is dragged over the window. @default 'Drop files to upload' */
  label?: string;
  /** Also takes files pasted from the clipboard, unless focus is in an `input`, a `textarea` or an editable element. @default false */
  paste?: boolean;
};
