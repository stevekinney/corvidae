/**
 * COR-2727: Chat's public session contract, proved against a real Operative
 * execution rather than hand-written frames.
 *
 * The run is Operative's own `createActiveRun` loop driven by its scripted
 * in-process provider and tool doubles (`@lostgradient/operative/testing`), so
 * nothing here needs Bureau, Weft, Interborough, a model, the network or a
 * browser. The run's events are projected onto Chat's wire vocabulary by the
 * small transport below and handed to `createChatSessionController` through its
 * public `transport` option; everything is read back through the public
 * controller and conversation, never through internals.
 *
 * Operative is a devDependency of `@lostgradient/chat` and is imported only by
 * this test file: no file Chat's browser build reaches imports it (the guard
 * test at the bottom reads the source tree to hold that line).
 */
import { createActiveRun, noToolCalls } from '@lostgradient/operative';
import {
  createScriptedGenerate,
  createScriptedTool,
  type ScriptedGenerate,
} from '@lostgradient/operative/testing';
import { createToolbox } from 'armorer';
import { describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createConversationHistory } from '../components/chat/builders.ts';
import type { ConversationHistory } from '../components/chat/conversation-model.ts';
import type {
  ChatRunAbortedNotice,
  ChatSessionTransport,
  ChatToolActivity,
} from './session-controller-support.ts';
import { createChatSessionController } from './session-controller.ts';
import type { ChatStreamEvent } from './stream-event-codec.ts';

type Frame = ChatStreamEvent extends infer Event
  ? Event extends unknown
    ? Omit<Event, 'wireVersion' | 'sequence'>
    : never
  : never;

/**
 * Runs one real Operative loop per transport turn and streams its events as
 * Chat frames. Returns the frames the run produced and the run's own result so
 * a test can compare what Chat saw with what Operative did.
 */
function createOperativeTransport(options: {
  generate: ScriptedGenerate;
  tools: ReturnType<typeof createScriptedTool>[];
}) {
  const sent: Frame[] = [];
  const results: Awaited<ReturnType<typeof createActiveRun>['result']>[] = [];
  const runs: ReturnType<typeof createActiveRun>[] = [];
  let abortReason = 'user';
  const transport: ChatSessionTransport = (request) => {
    const run = createActiveRun({
      generate: options.generate,
      toolbox: createToolbox(options.tools),
      // The run continues the very history the session handed the transport.
      conversation: new Conversation(request.conversation),
      stopWhen: noToolCalls(),
    });
    const frames: Frame[] = [];
    // One completed step is the unit Chat's wire speaks in: the step's text,
    // then each call it made, then each call's settlement.
    run.addEventListener('step.completed', (event) => {
      if (event.content) frames.push({ type: 'text', text: event.content });
      for (const call of event.toolCalls) {
        frames.push({
          type: 'tool_call',
          id: call.id,
          name: call.name,
          arguments: call.arguments as never,
        });
      }
      for (const result of event.results) {
        frames.push({
          type: 'tool_result',
          callId: result.toolCallId,
          outcome: result.outcome,
          content: result.result as never,
        });
      }
    });
    // Chat's cancellation reaches the run through the request's own signal.
    request.signal.addEventListener('abort', () => run.abort('user'), { once: true });
    runs.push(run);
    return (async function* () {
      const result = await run.result;
      results.push(result);
      let sequence = 0;
      const stamped = (frame: Frame): ChatStreamEvent =>
        ({ ...frame, wireVersion: 2, sequence: sequence++ }) as ChatStreamEvent;
      for (const frame of frames) {
        sent.push(frame);
        yield stamped(frame);
      }
      // The terminal: the run's own final history on success, a bare
      // cancellation notice when Operative stopped it.
      const terminal: Frame =
        result.finishReason === 'aborted'
          ? { type: 'run.aborted', reason: abortReason }
          : {
              type: 'run.completed',
              conversation: result.conversation.current,
              content: result.content,
              usage: result.usage,
              finishReason: 'stop',
            };
      sent.push(terminal);
      yield stamped(terminal);
    })();
  };
  return {
    transport,
    sent,
    results,
    /** Cancels the run from the host's side, the way a server-side stop would. */
    abortRun(reason: string) {
      abortReason = reason;
      runs[0]?.abort(reason);
    },
  };
}

function createSession(transport: ChatSessionTransport) {
  let conversation: ConversationHistory = createConversationHistory({ id: 'operative' });
  const toolActivity: ChatToolActivity[] = [];
  const aborted: ChatRunAbortedNotice[] = [];
  const elicitations: unknown[] = [];
  const controller = createChatSessionController({
    executionOwner: 'server',
    getConversation: () => conversation,
    setConversation: (next) => {
      conversation = next;
    },
    hooks: {
      onToolActivity: (activity) => void toolActivity.push(structuredClone(activity)),
      onRunAborted: (notice) => void aborted.push(structuredClone(notice)),
      onElicitation: (activity) => void elicitations.push(activity),
    },
    transport,
  });
  return {
    controller,
    toolActivity,
    aborted,
    elicitations,
    get conversation() {
      return conversation;
    },
  };
}

function rows(conversation: ConversationHistory) {
  return conversation.ids.map((id) => conversation.messages[id]!);
}

describe('chat session controller over a real Operative run', () => {
  test('streams the run, pairs each tool call with its result, and settles', async () => {
    const lookup = createScriptedTool('lookup', [{ kind: 'resolve', result: 'forty-two' }]);
    const generate = createScriptedGenerate([
      {
        kind: 'respond',
        response: {
          content: 'Looking that up.',
          toolCalls: [{ id: 'call-lookup-1', name: 'lookup', arguments: { question: 'answer' } }],
        },
      },
      { kind: 'respond', response: { content: 'The answer is forty-two.', toolCalls: [] } },
    ]);
    const { transport, sent, results } = createOperativeTransport({ generate, tools: [lookup] });
    const session = createSession(transport);

    await session.controller.adapter.sendMessage({ role: 'user', content: 'What is it?' }, []);

    // The run really executed: Operative's own result, provider and tool agree.
    expect(results).toHaveLength(1);
    expect(results[0]?.finishReason).toBe('stop-condition');
    expect(generate.callCount).toBe(2);
    expect(lookup.callCount).toBe(1);
    expect(lookup.calls[0]?.params).toEqual({ question: 'answer' });

    // Streamed content reached the session in order.
    const texts = sent.flatMap((frame) => (frame.type === 'text' ? [frame.text] : []));
    expect(texts).toEqual(['Looking that up.', 'The answer is forty-two.']);
    const transcript = rows(session.conversation);
    expect(transcript[0]?.role).toBe('user');
    const assistantText = transcript
      .filter((row) => row.role === 'assistant')
      .map((row) => JSON.stringify(row.content))
      .join(' ');
    expect(assistantText).toContain('Looking that up.');
    expect(assistantText).toContain('The answer is forty-two.');

    // Each tool call's identity matches its result's, on the wire and in the session.
    const calls = sent.flatMap((frame) => (frame.type === 'tool_call' ? [frame] : []));
    const toolResults = sent.flatMap((frame) => (frame.type === 'tool_result' ? [frame] : []));
    expect(calls.map((call) => call.id)).toEqual(['call-lookup-1']);
    expect(toolResults.map((result) => result.callId)).toEqual(['call-lookup-1']);
    expect(toolResults[0]).toMatchObject({ outcome: 'success', content: 'forty-two' });
    const sessionCalls = transcript.flatMap((row) => (row.toolCall ? [row.toolCall] : []));
    const sessionResults = transcript.flatMap((row) => (row.toolResult ? [row.toolResult] : []));
    expect(sessionCalls.map((call) => call.id)).toEqual(['call-lookup-1']);
    expect(sessionCalls.map((call) => call.name)).toEqual(['lookup']);
    expect(sessionResults.map((result) => result.callId)).toEqual(['call-lookup-1']);
    expect(sessionResults[0]).toMatchObject({ outcome: 'success', content: 'forty-two' });

    // Final state: settled, nothing pending, no unsupported action.
    expect(session.aborted).toEqual([]);
    expect(session.elicitations).toEqual([]);
    expect(JSON.stringify(transcript)).not.toContain('action_required');
    expect(JSON.stringify(transcript)).not.toContain('"approval"');
    expect(JSON.stringify(sent)).not.toContain('elicitation');
  });

  test('stopping the session cancels the Operative run and ends in a cancelled state', async () => {
    const lookup = createScriptedTool('lookup', [{ kind: 'resolve', result: 'never used' }]);
    const generate = createScriptedGenerate([
      { kind: 'block', barrier: 'provider-gate' },
      { kind: 'respond', response: { content: 'too late', toolCalls: [] } },
    ]);
    const { transport, sent, results } = createOperativeTransport({ generate, tools: [lookup] });
    const session = createSession(transport);

    const sending = session.controller.adapter.sendMessage({ role: 'user', content: 'Go' }, []);
    await generate.reached('provider-gate');
    void session.controller.adapter.stopGenerating?.('user');
    generate.release('provider-gate');
    await sending;

    // Operative observed the cancellation through Chat's request signal.
    expect(results[0]?.finishReason).toBe('aborted');
    expect(lookup.callCount).toBe(0);
    expect(sent.at(-1)).toEqual({ type: 'run.aborted', reason: 'user' });
    expect(sent.some((frame) => frame.type === 'tool_call')).toBe(false);

    // Chat's final state: a user stop is a cancellation, not a failure, and it
    // is the user's own act, so the host-abort observer stays silent.
    expect(session.aborted).toEqual([]);
    const transcript = rows(session.conversation);
    expect(transcript.map((row) => row.role)).toEqual(['user']);
    expect(transcript.some((row) => row.metadata['_deliveryStatus'] === 'failed')).toBe(false);
    expect(JSON.stringify(transcript)).not.toContain('too late');
    expect(session.elicitations).toEqual([]);
  });

  test('a run the host cancels reports one abort notice and leaves no tool rows', async () => {
    const lookup = createScriptedTool('lookup', [{ kind: 'resolve', result: 'never used' }]);
    const generate = createScriptedGenerate([
      { kind: 'block', barrier: 'provider-gate' },
      { kind: 'respond', response: { content: 'too late', toolCalls: [] } },
    ]);
    const { transport, sent, results, abortRun } = createOperativeTransport({
      generate,
      tools: [lookup],
    });
    const session = createSession(transport);

    const sending = session.controller.adapter.sendMessage({ role: 'user', content: 'Go' }, []);
    await generate.reached('provider-gate');
    abortRun('operator stopped the run');
    generate.release('provider-gate');
    await sending;

    expect(results[0]?.finishReason).toBe('aborted');
    expect(sent.at(-1)).toEqual({ type: 'run.aborted', reason: 'operator stopped the run' });
    expect(lookup.callCount).toBe(0);
    expect(session.aborted).toEqual([{ reason: 'operator stopped the run' }]);
    const transcript = rows(session.conversation);
    expect(transcript.map((row) => row.role)).toEqual(['user']);
    expect(transcript.flatMap((row) => (row.toolCall ? [row.toolCall] : []))).toEqual([]);
    expect(session.elicitations).toEqual([]);
  });
});

describe('Operative stays out of Chat’s browser graph', () => {
  const sourceRoot = join(import.meta.dir, '..', '..');
  const browserRoots = [sourceRoot, join(import.meta.dir, '..', '..', '..', 'browser')];

  function* sourceFiles(directory: string): Generator<string> {
    for (const name of readdirSync(directory)) {
      if (name === 'node_modules') continue;
      const path = join(directory, name);
      if (statSync(path).isDirectory()) yield* sourceFiles(path);
      else if (/\.(ts|svelte)$/.test(name) && !/\.test(-d)?\.ts$/.test(name)) yield path;
    }
  }

  test('no shipped source file imports Operative at runtime', () => {
    const offenders: string[] = [];
    for (const root of browserRoots) {
      for (const path of sourceFiles(root)) {
        const text = readFileSync(path, 'utf8');
        const runtimeImport =
          /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+['"]@lostgradient\/operative[^'"]*['"]/;
        if (runtimeImport.test(text) || /import\(\s*['"]@lostgradient\/operative/.test(text)) {
          offenders.push(path);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('Operative is declared a devDependency only', async () => {
    const manifest = (await Bun.file(join(sourceRoot, '..', 'package.json')).json()) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(manifest.dependencies?.['@lostgradient/operative']).toBeUndefined();
    expect(manifest.devDependencies?.['@lostgradient/operative']).toBe('workspace:*');
  });
});
