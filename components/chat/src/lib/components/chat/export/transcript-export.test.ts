/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { appendMessages, createConversationHistory } from '../builders.ts';
import type { ConversationHistory } from '../conversation-model.ts';
import { getMessages } from '../utilities/conversation.ts';
import { messagesToMarkdown } from '../utilities/index.ts';
import {
  DEFAULT_TRANSCRIPT_EXPORT_LABELS,
  downloadTranscript,
  hasTranscriptText,
  transcriptFilename,
  transcriptMarkdown,
} from './transcript-export.ts';

const conversation = appendMessages(
  createConversationHistory({ id: 'session-1' }),
  { id: 'u1', role: 'user', content: 'What is 2 + 2?' },
  { id: 'h1', role: 'user', content: 'internal', hidden: true },
  { id: 'a1', role: 'assistant', content: 'Four.' },
  { id: 'a2', role: 'assistant', content: '   ' },
);

/** A conversation holding what a tool did, which a transcript never carries. */
function withToolWork(base: ConversationHistory): ConversationHistory {
  const now = new Date().toISOString();
  const entries = [
    {
      id: 'tool-call',
      role: 'tool-use',
      content: '',
      toolCall: { id: 'call-1', name: 'lookup', arguments: { secret: 'API-KEY-123' } },
    },
    {
      id: 'tool-result',
      role: 'tool-result',
      content: 'TOOL-PAYLOAD-456',
      toolResult: { callId: 'call-1', outcome: 'success', content: 'TOOL-PAYLOAD-456' },
    },
    { id: 'system-row', role: 'system', content: 'SYSTEM-PROMPT-789' },
  ] as const;
  const messages = { ...base.messages } as Record<string, unknown>;
  const ids = [...base.ids];
  for (const entry of entries) {
    ids.push(entry.id);
    messages[entry.id] = {
      ...entry,
      position: ids.length - 1,
      createdAt: now,
      metadata: {},
      hidden: false,
    };
  }
  return { ...base, ids, messages } as unknown as ConversationHistory;
}

describe('transcriptMarkdown', () => {
  test('writes the title, the agent, and each message that was said, in order', () => {
    expect(transcriptMarkdown({ title: 'Arithmetic', agent: 'assistant', conversation })).toBe(
      '# Arithmetic\n\nAgent: `assistant`\n\n## You\n\nWhat is 2 + 2?\n\n## Assistant\n\nFour.\n',
    );
  });

  test('writes only the heading for a chat with nothing said', () => {
    const empty = createConversationHistory({ id: 'session-1' });

    expect(transcriptMarkdown({ title: 'Empty', agent: 'assistant', conversation: empty })).toBe(
      '# Empty\n\nAgent: `assistant`\n',
    );
  });

  test('translates the words it prints through the labels', () => {
    expect(
      transcriptMarkdown({
        title: 'Aritmética',
        agent: 'asistente',
        conversation,
        labels: {
          ...DEFAULT_TRANSCRIPT_EXPORT_LABELS,
          user: 'Tú',
          assistant: 'Asistente',
          agent: 'Agente',
        },
      }),
    ).toBe(
      '# Aritmética\n\nAgente: `asistente`\n\n## Tú\n\nWhat is 2 + 2?\n\n## Asistente\n\nFour.\n',
    );
  });

  test('keeps the privacy omissions: no tool call, tool result, system row or hidden row', () => {
    const exported = transcriptMarkdown({
      title: 'Work',
      agent: 'assistant',
      conversation: withToolWork(conversation),
    });

    for (const secret of ['API-KEY-123', 'TOOL-PAYLOAD-456', 'SYSTEM-PROMPT-789', 'internal']) {
      expect(exported).not.toContain(secret);
    }
    expect(exported).not.toContain('lookup');
    expect(exported).toBe(transcriptMarkdown({ title: 'Work', agent: 'assistant', conversation }));
  });
});

describe('the other formats Chat writes, compared (COR-2726)', () => {
  test('messagesToMarkdown writes every role it is given, so it is not the document a person hands on', () => {
    const held = getMessages(withToolWork(conversation), { includeHidden: false });
    const written = messagesToMarkdown(held);

    // The role-labelled export carries the tool's payload; the transcript never does.
    expect(written).toContain('TOOL-PAYLOAD-456');
    expect(
      transcriptMarkdown({
        title: 'Work',
        agent: 'assistant',
        conversation: withToolWork(conversation),
      }),
    ).not.toContain('TOOL-PAYLOAD-456');
  });

  test('the transcript heads each speaker with a level two heading where messagesToMarkdown bolds a role label', () => {
    const held = getMessages(conversation, { includeHidden: false });

    expect(messagesToMarkdown(held)).toContain('**');
    expect(transcriptMarkdown({ title: 'T', agent: 'a', conversation })).not.toContain('**');
  });
});

describe('hasTranscriptText', () => {
  test('is true when a message has text, and false when none does', () => {
    expect(hasTranscriptText(conversation)).toBe(true);
    expect(hasTranscriptText(createConversationHistory({ id: 'session-1' }))).toBe(false);
    expect(hasTranscriptText(withToolWork(createConversationHistory({ id: 'session-1' })))).toBe(
      false,
    );
  });
});

describe('transcriptFilename', () => {
  const day = new Date('2026-10-31T12:00:00.000Z');

  test('is the title and the day, with nothing a file system refuses', () => {
    expect(transcriptFilename('Plan: the week / next?', day)).toBe(
      'Plan the week next-2026-10-31.md',
    );
  });

  test('falls back to a name when the title leaves nothing', () => {
    expect(transcriptFilename('???', day)).toBe('chat-2026-10-31.md');
    expect(transcriptFilename('???', day, 'charla')).toBe('charla-2026-10-31.md');
  });
});

describe('downloadTranscript', () => {
  test('saves the document under its file name as Markdown', async () => {
    const saved: { href: string; download: string; type: string; text: string }[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const originalCreateElement = document.createElement.bind(document);
    let blob: Blob | undefined;
    URL.createObjectURL = (value: Blob | MediaSource) => {
      blob = value as Blob;
      return 'blob:transcript';
    };
    URL.revokeObjectURL = () => {};
    document.createElement = ((tag: string) => {
      const element = originalCreateElement(tag);
      if (tag === 'a') {
        (element as HTMLAnchorElement).click = () => {
          saved.push({
            href: (element as HTMLAnchorElement).href,
            download: (element as HTMLAnchorElement).download,
            type: blob?.type ?? '',
            text: '',
          });
        };
      }
      return element;
    }) as typeof document.createElement;

    try {
      downloadTranscript({
        title: 'Arithmetic',
        agent: 'assistant',
        conversation,
        now: new Date('2026-10-31T12:00:00.000Z'),
      });
      expect(saved).toHaveLength(1);
      expect(saved[0]?.download).toBe('Arithmetic-2026-10-31.md');
      expect(saved[0]?.type).toBe('text/markdown');
      expect(await blob?.text()).toBe(
        transcriptMarkdown({ title: 'Arithmetic', agent: 'assistant', conversation }),
      );
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      document.createElement = originalCreateElement;
    }
  });
});
