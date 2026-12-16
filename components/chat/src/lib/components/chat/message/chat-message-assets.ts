/**
 * The files a transcript row carries beside its text, drawn from addresses the host supplies:
 * what each is, how it is shown, and the words that name it.
 */
import { formatBytes } from '@lostgradient/foundation/utilities/format-bytes.ts';

/** One file on a row. The host owns where its bytes are served from. */
export interface ChatMessageAsset {
  /** Where the browser loads the file from. Chat never reads the bytes itself. */
  url: string;
  /** The file's media type, which decides whether it is shown, played or offered as a download. */
  mediaType: string;
  /** The file's name, when the host has it. A download says it instead of the media type. */
  name?: string | undefined;
  /** The file's size in bytes, when the host has it. */
  size?: number | undefined;
}

/** How a row shows a file. */
export type ChatMessageAssetKind = 'image' | 'audio' | 'video' | 'file';

/**
 * How a file of `mediaType` is shown: an image other than SVG is an image, audio and video are
 * played, and anything else is a download. SVG can carry script, so it is offered as a download.
 */
export function messageAssetKind(mediaType: string): ChatMessageAssetKind {
  const type = (mediaType.split(';', 1)[0] ?? '').trim().toLowerCase();
  if (type === 'image/svg+xml') return 'file';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  return 'file';
}

/** The words a row's files are named with. Every one can be replaced by the host. */
export interface ChatMessageAssetLabels {
  /** The accessible name of the list of files. Default `Files`. */
  list: string;
  /** The name of the image at `position` (1-based). Default `Image 1`. */
  image: (position: number) => string;
  /** The name of the audio clip at `position`. Default `Audio 1`. */
  audio: (position: number) => string;
  /** The name of the video at `position`. Default `Video 1`. */
  video: (position: number) => string;
  /** The text of a download: the file's name and size, never its media type. */
  download: (name?: string, size?: number) => string;
}

/** Default English labels for message attachments and their download actions. */
export const DEFAULT_CHAT_MESSAGE_ASSET_LABELS: ChatMessageAssetLabels = {
  list: 'Files',
  image: (position) => `Image ${position}`,
  audio: (position) => `Audio ${position}`,
  video: (position) => `Video ${position}`,
  download: (name, size) => {
    const facts = [name, size === undefined ? undefined : formatBytes(size)].filter(
      (fact): fact is string => fact !== undefined && fact !== '',
    );
    if (name !== undefined && name !== '') return facts.join(', ');
    return facts.length === 0 ? 'Download file' : `Download file, ${facts.join(', ')}`;
  },
};
