import type { HTMLAttributes } from 'svelte/elements';

import type {
  FileWithPath,
  RejectedFile,
} from '@lostgradient/file-upload/components/file-upload/file-upload.types.ts';

/** The props `DropZone` takes whether or not it filters by type. */
type DropZoneBaseProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-drop-zone`. */
  class?: string;
  /**
   * Called with the files a drop, or a paste when `paste` is set, delivered and `accept` allows.
   * It is not called when none of them are allowed.
   *
   * A drop zone is a pointer shortcut: dragging a file needs a pointer, and the window has no
   * control a keyboard can reach. Pair it with a control that picks files by keyboard, such as
   * `FileUpload`, or set `paste` so a keyboard user can paste a file.
   */
  onFilesAccepted: (files: File[]) => void;
  /**
   * Called with the same files as `onFilesAccepted`, each with its `path`: the path from a dropped
   * folder, such as `skill/run.ts`, or the file's name.
   */
  onFilesWithPaths?: (files: FileWithPath[]) => void;
  /**
   * Takes dropped folders: every file inside one is delivered, and the zone carries
   * `aria-busy="true"` while it reads. A folder dropped when this is off is refused with the
   * `folder` reason. @default false
   */
  foldersAllowed?: boolean;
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

/**
 * Props for the DropZone component. A zone that filters by type must also say what to do with the
 * files it refuses: with `accept` set, `onReject` is required, so a dropped file of the wrong type
 * is never silently thrown away.
 */
export type DropZoneProps = DropZoneBaseProps &
  (
    | {
        /** Native `accept` filter, as on `FileUpload`: extensions, media types and `type/*` patterns. Any file is taken when omitted. */
        accept?: undefined;
        /**
         * Called with what is refused. Without `accept` that is only a dropped folder when
         * `foldersAllowed` is off, or a file the browser could not read.
         */
        onReject?: (files: RejectedFile[]) => void;
      }
    | {
        /** Native `accept` filter, as on `FileUpload`: extensions, media types and `type/*` patterns. Any file is taken when omitted. */
        accept: string;
        /**
         * Called with the files `accept` refuses, from a drop or a paste, each with `FileUpload`'s
         * `wrong-type` reason and a message that names the file. It is not called when every file
         * is allowed, and not for a drop a nested target already took or a paste into a text
         * field. Required with `accept`: show the person why the file was not taken.
         */
        onReject: (files: RejectedFile[]) => void;
      }
  );
