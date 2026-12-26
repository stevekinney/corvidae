/** A `query` a test drives by hand: no process, no network. */

import type { ClaudeQuery } from './claude-query';
import { createEventQueue } from './event-queue';

export const expectedInitialization = {
  claude_code_version: '2.1.358',
  account: { apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty', tokenSource: 'none' },
};

export interface FakeSession {
  /** The options the runner passed to `query`. */
  readonly options: Record<string, unknown>;
  /** What the runner's prompt has yielded. */
  readonly prompts: unknown[];
  /** How many times the runner closed the query. */
  readonly closed: number;
  /** Whether the prompt has finished. */
  readonly promptEnded: boolean;
  send(message: unknown): void;
  /** Ends the stream, as a process that exits. */
  end(): void;
  /** Makes the stream throw, as a lost process. */
  fail(error: unknown): void;
  /** The `PreToolUse` hook's answer: `'deny'` or `'allow'`. */
  hook(name: unknown, input: unknown): Promise<'allow' | 'deny'>;
  /** What `canUseTool` answers. */
  ask(
    name: unknown,
    input: unknown,
    toolUseId?: string,
  ): Promise<{ readonly behavior: string; readonly updatedInput?: unknown }>;
}

export interface FakeClaude {
  readonly query: ClaudeQuery;
  readonly sessions: FakeSession[];
  /** What the next `initializationResult()` answers. */
  initialize: () => Promise<unknown>;
  /** Run as `query` is called, before it returns. */
  onQuery?: () => void;
}

interface Hook {
  (input: Record<string, unknown>): Promise<unknown>;
}

export function createFakeClaude(): FakeClaude {
  const sessions: FakeSession[] = [];
  const fake: FakeClaude = {
    sessions,
    initialize: async () => expectedInitialization,
    query: ({ prompt, options }) => {
      const messages = createEventQueue<{ value: unknown } | { error: unknown }>();
      const prompts: unknown[] = [];
      let closed = 0;
      let promptEnded = false;
      void (async () => {
        for await (const message of prompt) prompts.push(message);
        promptEnded = true;
      })();
      const session: FakeSession = {
        options,
        prompts,
        get closed() {
          return closed;
        },
        get promptEnded() {
          return promptEnded;
        },
        send: (value) => messages.push({ value }),
        end: () => messages.close(),
        fail: (error) => messages.push({ error }),
        async hook(name, input) {
          const hooks = options['hooks'] as { PreToolUse: { hooks: Hook[] }[] };
          const answer = (await hooks.PreToolUse[0]!.hooks[0]!({
            hook_event_name: 'PreToolUse',
            tool_name: name,
            tool_input: input,
          })) as { hookSpecificOutput?: { permissionDecision?: string } };
          return answer.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow';
        },
        async ask(name, input, toolUseId = 'tool-use-1') {
          const canUseTool = options['canUseTool'] as (
            tool: unknown,
            toolInput: unknown,
            context: unknown,
          ) => Promise<{ behavior: string; updatedInput?: unknown }>;
          return canUseTool(name, input, {
            toolUseID: toolUseId,
            signal: new AbortController().signal,
          });
        },
      };
      sessions.push(session);
      fake.onQuery?.();
      return {
        initializationResult: () => fake.initialize(),
        close: () => {
          closed += 1;
          messages.close();
        },
        async *[Symbol.asyncIterator]() {
          for await (const next of messages) {
            if ('error' in next) throw next.error;
            yield next.value;
          }
        },
      };
    },
  };
  return fake;
}

/** The `behavior` of a `canUseTool` answer. */
export async function behaviorOf(answer: Promise<{ readonly behavior: string }>): Promise<string> {
  const { behavior } = await answer;
  return behavior;
}

export const sessionId = 'session-1';

export const claudeMessages = {
  delta: (text: string) => ({
    type: 'stream_event',
    session_id: sessionId,
    parent_tool_use_id: null,
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
  }),
  assistant: (...content: unknown[]) => ({
    type: 'assistant',
    session_id: sessionId,
    parent_tool_use_id: null,
    message: { role: 'assistant', content },
  }),
  failed: (error: string, text = 'provider text') => ({
    type: 'assistant',
    session_id: sessionId,
    parent_tool_use_id: null,
    error,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  }),
  toolResult: (id: string, content: unknown, isError = false) => ({
    type: 'user',
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }],
    },
  }),
  success: () => ({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId }),
};
