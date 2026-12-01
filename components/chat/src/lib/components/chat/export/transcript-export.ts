/**
 * The transcript a person keeps: a Markdown document of what was said, and the name and download
 * of the file it is saved as (COR-2726).
 *
 * This is the privacy-preserving export. It writes only the text of the messages the person sent
 * and the assistant replied with, in order. Tool calls and their results, system and developer
 * rows, hidden rows (rows a host holds for its own reading) and a message with no text of its own
 * (files only) are left out, because none of them is something that was said and a tool payload
 * may hold what the person never meant to leave the page. `ConversationExportActions` copies a
 * conversation's messages as they are held (for a developer's own reading), and
 * `messagesToMarkdown` writes every role it is given with its role label; this writes the document a
 * person hands on.
 *
 * @module
 */
import type { ConversationHistory } from '../conversation-model.ts';
import { getMessageText } from '../utilities/index.ts';

/** The media type of the file the export saves. */
export const TRANSCRIPT_EXPORT_TYPE = 'text/markdown';

/** The words a transcript prints; a host translates them. */
export type TranscriptExportLabels = {
  /** The heading over what the person sent. Default `You`. */
  readonly user: string;
  /** The heading over what the assistant replied. Default `Assistant`. */
  readonly assistant: string;
  /** The label before the agent's name. Default `Agent`. */
  readonly agent: string;
  /** The file's name when the title leaves nothing. Default `chat`. */
  readonly fallbackFilename: string;
};

/** The English words of a transcript. */
export const DEFAULT_TRANSCRIPT_EXPORT_LABELS: TranscriptExportLabels = {
  user: 'You',
  assistant: 'Assistant',
  agent: 'Agent',
  fallbackFilename: 'chat',
};

/** The sections of the export: what each message the person sent or the agent replied with said. */
function sectionsOf(conversation: ConversationHistory, labels: TranscriptExportLabels): string[] {
  const speakers: Readonly<Record<string, string | undefined>> = Object.assign(
    Object.create(null) as Record<string, string | undefined>,
    { user: labels.user, assistant: labels.assistant },
  );
  return conversation.ids.flatMap((id) => {
    const message = conversation.messages[id];
    if (message === undefined || message.hidden) return [];
    const speaker = speakers[message.role];
    if (speaker === undefined) return [];
    const text = getMessageText(message).trim();
    return text === '' ? [] : [`## ${speaker}\n\n${text}`];
  });
}

/** Whether the conversation has anything to export. */
export function hasTranscriptText(
  conversation: ConversationHistory,
  labels: TranscriptExportLabels = DEFAULT_TRANSCRIPT_EXPORT_LABELS,
): boolean {
  return sectionsOf(conversation, labels).length > 0;
}

/**
 * The conversation as a Markdown document a person can keep: the title, the agent, and each
 * message the person sent or the agent replied with, in order.
 */
export function transcriptMarkdown(input: {
  readonly title: string;
  readonly agent: string;
  readonly conversation: ConversationHistory;
  readonly labels?: TranscriptExportLabels;
}): string {
  const labels = input.labels ?? DEFAULT_TRANSCRIPT_EXPORT_LABELS;
  return (
    [
      `# ${input.title}`,
      `${labels.agent}: \`${input.agent}\``,
      ...sectionsOf(input.conversation, labels),
    ].join('\n\n') + '\n'
  );
}

/** The characters a file system refuses. */
const UNSAFE_FILENAME = /[\\/:*?"<>|]+/g;

/** The file's name: the title with nothing a file system refuses, and the day it was exported. */
export function transcriptFilename(
  title: string,
  now: Date = new Date(),
  fallback: string = DEFAULT_TRANSCRIPT_EXPORT_LABELS.fallbackFilename,
): string {
  const base = title
    .replace(/\p{Cc}/gu, '')
    .replace(UNSAFE_FILENAME, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${base === '' ? fallback : base}-${now.toISOString().slice(0, 10)}.md`;
}

/** Saves `text` as a file named `filename`: a DOM side effect, kept apart from what the file holds. */
export function downloadTranscriptText(
  text: string,
  filename: string,
  type: string = TRANSCRIPT_EXPORT_TYPE,
): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Downloads the conversation as the Markdown file {@link transcriptFilename} names. Throws when the
 * browser refuses, so the host says so.
 */
export function downloadTranscript(input: {
  readonly title: string;
  readonly agent: string;
  readonly conversation: ConversationHistory;
  readonly labels?: TranscriptExportLabels;
  readonly now?: Date;
}): void {
  const labels = input.labels ?? DEFAULT_TRANSCRIPT_EXPORT_LABELS;
  downloadTranscriptText(
    transcriptMarkdown(input),
    transcriptFilename(input.title, input.now, labels.fallbackFilename),
    TRANSCRIPT_EXPORT_TYPE,
  );
}
