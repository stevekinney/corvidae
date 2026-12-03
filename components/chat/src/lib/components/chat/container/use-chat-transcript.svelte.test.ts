import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';
import { appendStreamingMessage, updateStreamingMessage } from '../builders.ts';
import type { ConversationHistory, Message } from '../conversation-model.ts';
import { createTranscriptFixture } from './use-chat-transcript-test-fixture.svelte.ts';

function message(
  id: string,
  role: Message['role'] = 'assistant',
  metadata: Message['metadata'] = {},
): Message {
  return {
    id,
    role,
    content: id,
    position: 0,
    createdAt: '2026-06-01T12:00:00.000Z',
    metadata,
    hidden: false,
  };
}

function toolCallMessage(id: string): Message {
  return {
    ...message(id, 'tool-call'),
    toolCall: { id, name: 'check', arguments: {} },
  };
}

function conversation(messages: Message[]): ConversationHistory {
  return {
    schemaVersion: 8,
    id: 'conversation',
    status: 'active',
    metadata: {},
    ids: messages.map((item) => item.id),
    messages: Object.fromEntries(messages.map((item) => [item.id, item])),
    createdAt: '2026-06-01T12:00:00.000Z',
    updatedAt: '2026-06-01T12:00:00.000Z',
  };
}

describe('useChatTranscript live inputs', () => {
  test('reacts to conversation, unread, typing, grouping, and reasoning changes', async () => {
    const fixture = createTranscriptFixture(
      conversation([{ ...message('first', 'assistant', { streaming: true }), content: '' }]),
    );
    const { transcript } = fixture;

    expect(transcript.messages.map((item) => item.id)).toEqual(['first']);
    fixture.setStreaming(true);
    fixture.setFirstUnreadId('first');
    await tick();

    expect(transcript.reasoningStreaming).toBe(false);
    expect(transcript.renderRows.map((item) => item.type)).toContain('unread-divider');
    expect(transcript.showTypingIndicator).toBe(true);

    fixture.setStreamingMessageId('');
    await tick();
    expect(transcript.showTypingIndicator).toBe(true);

    fixture.setReasoning((item) => (item.id === 'first' ? 'thinking' : undefined));
    fixture.setStreamingMessageId('first');
    await tick();
    expect(transcript.reasoningStreaming).toBe(true);
    expect(transcript.showTypingIndicator).toBe(false);

    fixture.setConversation(
      conversation([message('first', 'assistant', { streaming: true }), toolCallMessage('call')]),
    );
    await tick();
    expect(
      transcript.renderRows.some(
        (item) => item.type === 'tool-call-group' && item.messages.some(({ id }) => id === 'call'),
      ),
    ).toBe(true);
    fixture.setUngroupAllToolCalls(true);
    await tick();
    expect(
      transcript.renderRows.some((item) => item.type === 'message' && item.message.id === 'call'),
    ).toBe(true);
    fixture.setUngroupAllToolCalls(false);
    await tick();
    expect(
      transcript.renderRows.some(
        (item) => item.type === 'tool-call-group' && item.messages.some(({ id }) => id === 'call'),
      ),
    ).toBe(true);

    fixture.setReasoning(undefined);
    fixture.setConversation(
      conversation([{ ...message('first', 'assistant', { streaming: true }), content: '' }]),
    );
    fixture.setStreamingMessageId(null);
    await tick();
    expect(transcript.reasoningStreaming).toBe(false);
    expect(transcript.showTypingIndicator).toBe(true);

    fixture.setStreamingMessageId('first');
    fixture.setStreamingContent('first token');
    fixture.setConversation(conversation([message('first'), message('second')]));
    fixture.setUngroupAllToolCalls(true);
    await tick();

    expect(transcript.messages).toHaveLength(2);
    // The streamed answer has text, so its caret says the run works and the dots go (R2).
    expect(transcript.showTypingIndicator).toBe(false);
  });

  test('keeps the separate typing row when streaming starts before an assistant row exists', async () => {
    const fixture = createTranscriptFixture(conversation([message('user-first', 'user')]));
    const { transcript } = fixture;

    fixture.setStreaming(true);
    await tick();

    expect(transcript.showTypingIndicator).toBe(true);
    expect(transcript.renderRows.map((item) => item.type)).toContain('typing');
  });

  test('appends typing below an assistant reply while a run is active and nothing else reports progress', async () => {
    const fixture = createTranscriptFixture(
      conversation([message('user-first', 'user'), message('assistant-reply')]),
    );
    const { transcript } = fixture;

    fixture.setStreaming(true);
    await tick();

    expect(transcript.showTypingIndicator).toBe(true);
    expect(transcript.renderRows.map((item) => item.type)).toContain('typing');
  });

  test('keeps the separate typing row after beginStreaming reserves a row before content arrives', async () => {
    const fixture = createTranscriptFixture(
      conversation([{ ...message('first', 'assistant', { streaming: true }), content: '' }]),
    );
    const { transcript } = fixture;

    fixture.setStreaming(true);
    fixture.setStreamingMessageId('first');
    await tick();

    expect(transcript.showTypingIndicator).toBe(true);
    expect(transcript.renderRows.map((item) => item.type)).toContain('typing');

    fixture.setStreamingContent('first token');
    await tick();

    // Partial text has streamed: its caret shows the work, so the dots and their row go (R2).
    expect(transcript.showTypingIndicator).toBe(false);
    expect(transcript.renderRows.map((item) => item.type)).not.toContain('typing');
  });

  test('a turn picked up again (Continue, Retry now) shows its caret and no dots once the host says it streams (R2)', async () => {
    // The reply kept its text and carries no streaming marker: the host's turn state says it is
    // being written on.
    const fixture = createTranscriptFixture(
      conversation([message('user-first', 'user'), message('partial')]),
    );
    const { transcript } = fixture;
    fixture.setStreaming(true);
    await tick();
    // With no word from the host a reply that is not under way keeps the dots, its only sign.
    expect(transcript.showTypingIndicator).toBe(true);

    for (const kind of ['streaming'] as const) {
      fixture.setTurnState(() => ({ kind }));
      await tick();
      expect(transcript.showTypingIndicator, kind).toBe(false);
      expect(transcript.renderRows.map((item) => item.type)).not.toContain('typing');
    }

    // A turn the host calls complete is not being written on: the active run keeps its dots.
    fixture.setTurnState(() => ({ kind: 'complete' }));
    await tick();
    expect(transcript.showTypingIndicator).toBe(true);
  });

  test('recognizes the canonical Conversationalist streaming marker for content-driven streams', async () => {
    const started = appendStreamingMessage(conversation([]), 'assistant', undefined, {
      now: () => '2026-06-01T12:00:00.000Z',
      randomId: () => 'streaming-assistant',
    });
    const fixture = createTranscriptFixture(started.conversation);
    const { transcript } = fixture;

    fixture.setStreaming(true);
    await tick();

    expect(transcript.showTypingIndicator).toBe(true);

    fixture.setConversation(
      updateStreamingMessage(started.conversation, started.messageId, 'first token', {
        now: () => '2026-06-01T12:00:01.000Z',
        randomId: () => 'unused',
      }),
    );
    await tick();

    // Partial text has streamed: its caret shows the work, so the dots and their row go (R2).
    expect(transcript.showTypingIndicator).toBe(false);
    expect(transcript.renderRows.map((item) => item.type)).not.toContain('typing');
  });
});
