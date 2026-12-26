/** A Copilot SDK client that answers as the test says and records what it was given. */

import type { CopilotClientPort, CopilotSessionPort } from './copilot-client';

interface ToolDefinition {
  readonly name: string;
  readonly skipPermission: boolean;
  handler(input: unknown, invocation: unknown): Promise<unknown>;
}

interface SessionConfiguration {
  readonly model: string;
  readonly github: { readonly token: string };
  readonly tools: {
    readonly availableTools: readonly string[];
    readonly definitions: readonly ToolDefinition[];
  };
  readonly permissions: { onRequest(): unknown };
  readonly systemMessage?: unknown;
}

export interface FakeSession {
  readonly configuration: SessionConfiguration;
  readonly resumed: string | undefined;
  readonly prompts: string[];
  disconnected: number;
  /** Delivers one event to the runner. */
  emit(event: unknown): void;
  /** Ends the pending `sendAndWait` as a lost runtime does. */
  lose(): void;
  /** Calls a tool as the runtime would. */
  call(
    name: string,
    input: unknown,
    invocation?: Record<string, unknown>,
  ): Promise<{ readonly resultType: string; readonly textResultForLlm: string }>;
}

interface FakeClientRecord {
  readonly options: {
    readonly mode: string;
    readonly runtime: {
      readonly kind: string;
      readonly env: Record<string, string>;
      readonly workingDirectory: string;
      readonly baseDirectory: string;
    };
    readonly github: { readonly token: string; readonly useLoggedInUser: boolean };
  };
  started: number;
  stopped: number;
  readonly sessions: FakeSession[];
  /** Aborted when the client is stopped, for a test that passes it on to a fake provider. */
  signal?: AbortSignal;
}

export interface FakeCopilot {
  createClient: (options: Record<string, unknown>) => CopilotClientPort;
  readonly clients: FakeClientRecord[];
  /** What each method answers. A test replaces any of them. */
  start(): Promise<void>;
  status(record: FakeClientRecord): Promise<unknown>;
  models(record: FakeClientRecord): Promise<unknown>;
  /** Runs before a session is handed back. */
  opening(): Promise<void>;
  sessionId: string;
  onPrompt(session: FakeSession, record: FakeClientRecord): void;
}

export const login = 'octocat';
export const sessionId = 'session-1';

export const copilotEvents = {
  delta: (text: string) => ({ type: 'assistant.message_delta', data: { deltaContent: text } }),
  message: (text: string) => ({ type: 'assistant.message', data: { content: text } }),
  idle: (data: Record<string, unknown> = {}) => ({ type: 'session.idle', data }),
  error: (errorType: string, message = 'provider words') => ({
    type: 'session.error',
    data: { errorType, message },
  }),
};

export function createFakeCopilot(): FakeCopilot {
  const fake: FakeCopilot = {
    clients: [],
    start: async () => undefined,
    status: async () => ({ isAuthenticated: true, authType: 'token', login }),
    models: async () => [{ id: 'gpt-test', capabilities: { supports: { vision: true } } }],
    opening: async () => undefined,
    sessionId,
    onPrompt: () => undefined,
    createClient: (options) => {
      const record: FakeClientRecord = {
        options: options as FakeClientRecord['options'],
        started: 0,
        stopped: 0,
        sessions: [],
      };
      fake.clients.push(record);
      const open = async (
        configuration: Record<string, unknown>,
        resumed: string | undefined,
      ): Promise<CopilotSessionPort> => {
        await fake.opening();
        const handlers: ((event: unknown) => void)[] = [];
        const waiting = Promise.withResolvers<unknown>();
        waiting.promise.catch(() => undefined);
        const identifier = resumed ?? fake.sessionId;
        const session: FakeSession = {
          configuration: configuration as unknown as SessionConfiguration,
          resumed,
          prompts: [],
          disconnected: 0,
          emit: (event) => {
            for (const handler of handlers) handler(event);
          },
          lose: () => waiting.reject(new Error('Session disconnected while waiting')),
          call: (name, input, invocation = {}) => {
            const tool = session.configuration.tools.definitions.find(
              (each) => each.name === name,
            )!;
            return tool.handler(input, {
              sessionId: identifier,
              toolCallId: 'call-1',
              toolName: name,
              arguments: input,
              ...invocation,
            }) as ReturnType<FakeSession['call']>;
          },
        };
        record.sessions.push(session);
        const receive = ({ prompt }: { readonly prompt: string }): void => {
          session.prompts.push(prompt);
          fake.onPrompt(session, record);
        };
        return {
          sessionId: identifier,
          send: async (message) => {
            receive(message);
            return 'message-1';
          },
          sendAndWait: (message) => {
            receive(message);
            return waiting.promise;
          },
          on: (handler) => {
            handlers.push(handler);
            return () => undefined;
          },
          disconnect: async () => void (session.disconnected += 1),
        };
      };
      return {
        start: async () => {
          await fake.start();
          record.started += 1;
        },
        getAuthStatus: () => fake.status(record),
        listModels: () => fake.models(record),
        createSession: (configuration) => open(configuration, undefined),
        resumeSession: (resumed, configuration) => open(configuration, resumed),
        forceStop: async () => void (record.stopped += 1),
      };
    },
  };
  return fake;
}
