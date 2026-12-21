/**
 * Operative's provider contract suite — `@lostgradient/operative/provider-testing`.
 *
 * Every model provider has to honor the same shared behavior: it registers under one name, hands
 * its whole configuration (an injected `client` included) to its factory for both the whole-response
 * and the streaming path, attaches the backend descriptor for the model it resolved, and keeps tools
 * the toolbox marks unavailable out of the request. {@link runProviderContract} registers one
 * `bun:test` suite that checks all of it against a single provider, so a provider package runs the
 * suite against itself instead of copying the cases. Only what differs between vendors (the shape of
 * the mock client and of the request it records) comes from the provider, through the subject.
 *
 * A provider's own tests also have to prove what survives the agent loop (a provider-issued call id
 * reaching the next request, say), so the entry exports the two loop seams those tests drive
 * directly, {@link executeLoop} and {@link sealDanglingToolCalls}.
 *
 * Suite registration is deliberately outside the package root, so a runtime consumer never loads
 * `bun:test`.
 *
 * @module operative/provider-testing
 */

import { createTool, createToolbox, type AnyToolbox } from 'armorer';
import { describe, expect, it } from 'bun:test';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import { createAgent } from './create-agent.ts';
import { readBackendDescriptors } from './providers/backend-descriptor-attachment.ts';
import { isProviderContractError } from './providers/errors.ts';
import type { BackendDescriptor } from './providers/model-catalog.ts';
import type { ProviderDefinition } from './providers/provider-definition.ts';
import type { AbnormalProviderStop } from './providers/provider-stop.ts';
import { withStreaming } from './streaming.ts';
import type {
  GenerateContext,
  GenerateFunction,
  StreamingGenerateFunction,
  StreamingHandle,
  TokenUsage,
} from './types.ts';

export { executeLoop } from './loop.ts';
export { sealDanglingToolCalls } from './run-step-support.ts';

/** A mock vendor client together with the requests it has recorded. */
export interface ProviderContractMockClient<Call extends object = object> {
  /** The client to inject through the `client` field of the provider's configuration. */
  readonly client: unknown;
  /** Every request the mock has received so far, in order. */
  readonly calls: readonly Call[];
}

/**
 * What differs between vendors: which models the suite configures, the text the mock answers with,
 * and how to read a recorded request.
 */
export interface ProviderContractFixtures<Call extends object = object> {
  /** The name the provider's definition registers under. */
  readonly name: string;
  /** The catalog rows the provider's package ships; the suite checks the factories attach these. */
  readonly rows: readonly BackendDescriptor[];
  /** A provider-native model identifier `rows` has a row for. */
  readonly model: string;
  /** A model identifier the model catalog has no row for. */
  readonly unknownModel: string;
  /** The text the mock client's canned response carries, for both the whole and the streamed path. */
  readonly text: string;
  /** Reads the model a recorded request asked for. */
  readModel(call: Call): unknown;
  /** Reads the response-token cap a recorded request carried. */
  readMaximumTokens(call: Call): unknown;
  /**
   * Whether the provider sends the configured response-token cap. Defaults to `true`; a provider
   * whose endpoint rejects the field (a ChatGPT plan's) sets `false`, and the suite then asserts
   * that no cap was sent.
   */
  readonly sendsMaximumTokens?: boolean | undefined;
  /** Reads the names of the tools a recorded request offered, or `undefined` when it offered none. */
  readToolNames(call: Call): readonly string[] | undefined;
}

/** The provider a contract suite runs against. */
export interface ProviderContractSubject<Call extends object = object> {
  /** The provider's definition, as a host registers it. */
  readonly definition: ProviderDefinition;
  /**
   * Builds a fresh mock client whose canned response is {@link ProviderContractFixtures.text}.
   *
   * @param shape - `generate` for a client serving the whole-response path, `stream` for one serving
   * the streaming path.
   */
  createMockClient(shape: 'generate' | 'stream'): ProviderContractMockClient<Call>;
  /** The vendor-specific values the suite configures and reads. */
  readonly fixtures: ProviderContractFixtures<Call>;
}

const MAXIMUM_TOKENS = 77;

function makeContext(toolbox: AnyToolbox = createToolbox([])): GenerateContext {
  return { conversation: new Conversation(), step: 0, toolbox };
}

function makeStreamingHandle(): StreamingHandle {
  return { update: () => {}, messageId: 'test-message-id' };
}

function withoutFreshness(descriptor: BackendDescriptor): Omit<BackendDescriptor, 'freshness'> {
  const { freshness: _freshness, ...rest } = descriptor;
  return rest;
}

/**
 * Registers the provider contract as a `bun:test` suite named after the provider.
 *
 * Call it at the top level of a test file, once per provider.
 *
 * @param subject - The provider to check and the vendor-specific values to check it with.
 */
export function runProviderContract<Call extends object>(
  subject: ProviderContractSubject<Call>,
): void {
  const { definition, fixtures } = subject;

  // The configured cap reaches the request, unless the provider declares its endpoint takes none.
  const expectConfiguredCap = (call: Call) => {
    const sent = fixtures.readMaximumTokens(call);
    if (fixtures.sendsMaximumTokens === false) expect(sent).toBeUndefined();
    else expect(sent).toBe(MAXIMUM_TOKENS);
  };

  // A variable, not a literal at the call site: `client` is not a field of the shared base
  // configuration, which is exactly the point of passing the whole object through.
  const configure = (model: string, client: unknown, maximumTokens?: number) => ({
    provider: fixtures.name,
    model,
    client,
    ...(maximumTokens === undefined ? {} : { maximumTokens }),
  });
  if (definition.generate === undefined || definition.stream === undefined) {
    throw new TypeError(`${fixtures.name} provider contract requires generate and stream`);
  }
  // Invoke through `definition` so method-based provider definitions retain their `this` binding.
  const generateFactory = (configuration: Parameters<typeof definition.generate>[0]) =>
    definition.generate!(configuration, {});
  const streamFactory = (configuration: Parameters<typeof definition.stream>[0]) =>
    definition.stream!(configuration, {});

  describe(`${fixtures.name} provider contract`, () => {
    it('names the definition after its provider and fits the string-keyed ProviderDefinition', () => {
      const registered: ProviderDefinition = definition;

      expect(registered.name).toBe(fixtures.name);
    });

    it('passes the whole configuration, including client, to the generate factory', async () => {
      const mock = subject.createMockClient('generate');
      const generate = generateFactory(configure(fixtures.model, mock.client, MAXIMUM_TOKENS));

      const response = await generate(makeContext());

      expect(mock.calls).toHaveLength(1);
      expect(fixtures.readModel(mock.calls[0]!)).toBe(fixtures.model);
      expectConfiguredCap(mock.calls[0]!);
      expect(response.content).toBe(fixtures.text);
    });

    it('passes the whole configuration, including client, to the stream factory', async () => {
      const mock = subject.createMockClient('stream');
      const stream = streamFactory(configure(fixtures.model, mock.client, MAXIMUM_TOKENS));

      await stream({ ...makeContext(), streaming: makeStreamingHandle() });

      expect(mock.calls).toHaveLength(1);
      expect(fixtures.readModel(mock.calls[0]!)).toBe(fixtures.model);
      expectConfiguredCap(mock.calls[0]!);
    });

    it('attaches exactly the backend descriptor matching the resolved model', () => {
      const mock = subject.createMockClient('generate');
      const generate = generateFactory(configure(fixtures.model, mock.client));
      const expected = fixtures.rows.find(
        (descriptor) =>
          descriptor.provider === fixtures.name && descriptor.model === fixtures.model,
      );
      const attached = readBackendDescriptors(generate);

      expect(attached).toHaveLength(1);
      expect(expected).toBeDefined();
      // The factories read the wall clock through the catalog's default `now`, so the comparison
      // strips `freshness` rather than pinning it and checks separately that it is an ISO timestamp.
      expect(withoutFreshness(attached[0]!)).toEqual(withoutFreshness(expected!));
      expect(attached[0]!.freshness).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('attaches no backend descriptor for a model with no catalog row', () => {
      const mock = subject.createMockClient('generate');
      const generate = generateFactory(configure(fixtures.unknownModel, mock.client));

      expect(readBackendDescriptors(generate)).toEqual([]);
    });

    it('omits tools the toolbox marks unavailable from the request payload', async () => {
      const mock = subject.createMockClient('generate');
      const generate = generateFactory(configure(fixtures.model, mock.client));
      const toolbox = createToolbox([
        createTool({
          name: 'available-tool',
          description: 'Available tool',
          input: z.object({}),
          availability: () => true,
          async execute() {
            return 'ok';
          },
        }),
        createTool({
          name: 'unavailable-tool',
          description: 'Unavailable tool',
          input: z.object({}),
          availability: () => false,
          async execute() {
            return 'hidden';
          },
        }),
      ]);

      await generate(makeContext(toolbox));

      expect(fixtures.readToolNames(mock.calls[0]!)).toEqual(['available-tool']);
    });
  });
}

/** The stops a provider response can end on that the run must refuse, bar the missing signal. */
export type ProviderStoppedKind = Exclude<AbnormalProviderStop, 'no-terminal-signal'>;

/**
 * One scripted conversation for the stop suite. The agent calls the tool named {@link toolName}
 * with `toolRound`'s arguments, and then the provider answers with the response under test:
 * `stopped`, ended the way `stop` says, carrying a call to the same tool when `withToolCall`.
 * An adapter builds its vendor's response bodies from these values. The usage numbers are what the
 * suite expects the run to total.
 */
export interface ProviderStopScenario {
  /** The normalized end of the response under test. `tool-calls` for the invalid-arguments row. */
  readonly stop: AbnormalProviderStop | 'tool-calls';
  /** Whether the stopped response contains a tool call. */
  readonly withToolCall: boolean;
  /** Name of the tool used by the scenario. */
  readonly toolName: string;
  /** The first response: a normal tool round that must execute. */
  readonly toolRound: {
    readonly id: string;
    readonly arguments: { readonly note: string };
    readonly usage: TokenUsage;
  };
  /** The second response: the one under test. */
  readonly stopped: {
    readonly id: string;
    readonly arguments: { readonly note: string };
    readonly text: string;
    readonly usage: TokenUsage;
  };
}

/** Builds a provider, over a fake vendor client, for one {@link ProviderStopScenario}. */
export interface ProviderStopBuilders {
  /** The whole-response provider: its generate function over a fake client. */
  whole(scenario: ProviderStopScenario): GenerateFunction;
  /** The streaming provider: its stream function over a fake client. The suite wraps it. */
  streamed(scenario: ProviderStopScenario): StreamingGenerateFunction;
}

/** What an adapter supplies to {@link runProviderStopContract}. */
export interface ProviderStopFixtures {
  /** Provider name used in the contract's test descriptions. */
  readonly name: string;
  /**
   * One entry per stop the suite refuses. `not-applicable` is for a vendor that has no such value
   * (it has to be written down, so a missing row is never a silent gap).
   */
  readonly stops: Readonly<Record<ProviderStoppedKind, ProviderStopBuilders | 'not-applicable'>>;
  /** A stream that ends after the response began, with no terminal signal. */
  readonly noTerminalSignal:
    ((scenario: ProviderStopScenario) => StreamingGenerateFunction) | 'not-applicable';
  /**
   * A whole response that ends normally but whose tool call carries arguments that are not valid
   * JSON (cut off mid-object). The suite's tool has only optional parameters, so a parser that
   * swallows the failure into `{}` would run it.
   */
  readonly invalidToolArguments:
    ((scenario: ProviderStopScenario) => GenerateFunction) | 'not-applicable';
}

const TOOL_NAME = 'record_note';
const TOOL_ROUND_USAGE: TokenUsage = { prompt: 10, completion: 5, total: 15 };
const STOPPED_USAGE: TokenUsage = { prompt: 20, completion: 7, total: 27 };

function scenarioFor(
  stop: ProviderStopScenario['stop'],
  withToolCall: boolean,
): ProviderStopScenario {
  return {
    stop,
    withToolCall,
    toolName: TOOL_NAME,
    toolRound: { id: 'call_round', arguments: { note: 'first' }, usage: TOOL_ROUND_USAGE },
    stopped: {
      id: 'call_stopped',
      arguments: { note: 'second' },
      text: 'The stopped text.',
      usage: STOPPED_USAGE,
    },
  };
}

/**
 * Runs a real agent over `generate` with a retry budget of three and one tool, and returns what
 * the run did. `generateCalls` counts how often the agent asked the provider for a response.
 */
async function runStoppedAgent(build: (counted: { calls: number }) => GenerateFunction) {
  const counted = { calls: 0 };
  // A call with no note is recorded as a marker, not `undefined`: `toEqual` ignores a trailing one.
  const notes: string[] = [];
  const recordNote = createTool({
    name: TOOL_NAME,
    description: 'Records a note',
    input: z.object({ note: z.string().optional() }),
    execute: async ({ note }) => {
      notes.push(note ?? '(no note)');
      return 'noted';
    },
  });
  const agent = createAgent({
    generate: build(counted),
    tools: { [TOOL_NAME]: recordNote },
    retry: { attempts: 3 },
  });
  const result = await agent.run('Go.').result();
  return { result, notes, counted };
}

function countedWhole(generate: GenerateFunction, counted: { calls: number }): GenerateFunction {
  return (context) => {
    counted.calls += 1;
    return generate(context);
  };
}

function countedStream(
  stream: StreamingGenerateFunction,
  counted: { calls: number },
): GenerateFunction {
  return withStreaming((context) => {
    counted.calls += 1;
    return stream(context);
  });
}

/**
 * Asserts, through a real agent, that a response the provider ended abnormally fails the run: the
 * run ends `error` with the typed provider error as its cause, no tool from the discarded response
 * ran, the discarded response's usage is in the run's usage exactly once, and the provider was
 * asked once for it despite a retry budget.
 */
export async function checkProviderStoppedRun(
  build: (counted: { calls: number }) => GenerateFunction,
): Promise<void> {
  const { result, notes, counted } = await runStoppedAgent(build);

  expect(result.finishReason).toBe('error');
  const cause = (result.error as { cause?: unknown } | undefined)?.cause;
  expect(isProviderContractError(cause)).toBe(true);
  expect(notes).toEqual(['first']);
  expect(counted.calls).toBe(2);
  expect(result.usage.prompt).toBe(TOOL_ROUND_USAGE.prompt + STOPPED_USAGE.prompt);
  expect(result.usage.completion).toBe(TOOL_ROUND_USAGE.completion + STOPPED_USAGE.completion);
  expect(result.usage.total).toBe(TOOL_ROUND_USAGE.total + STOPPED_USAGE.total);
}

/**
 * Asserts, through a real agent, that a tool call whose arguments are not valid JSON never runs
 * the tool. The suite's tool takes only optional parameters, so a parser that swallows the failure
 * into `{}` would run it.
 */
export async function checkProviderInvalidToolArguments(
  build: (counted: { calls: number }) => GenerateFunction,
): Promise<void> {
  const { notes } = await runStoppedAgent(build);

  expect(notes).toEqual(['first']);
}

/**
 * Registers the stop suite: for every abnormal end a vendor can report, whole and streamed, with
 * and without a tool call in the discarded response, the run fails typed and runs nothing from it.
 * It also covers a stream with no terminal signal and a whole response with unparseable tool-call
 * arguments. Call it at the top level of a test file, once per provider, beside
 * {@link runProviderContract}.
 */
export function runProviderStopContract(fixtures: ProviderStopFixtures): void {
  describe(`${fixtures.name} stopped-response contract`, () => {
    for (const [stop, builders] of Object.entries(fixtures.stops) as Array<
      [ProviderStoppedKind, ProviderStopBuilders | 'not-applicable']
    >) {
      if (builders === 'not-applicable') continue;
      for (const withToolCall of [false, true]) {
        const label = withToolCall ? 'with a tool call' : 'text only';
        it(`fails the run typed on a ${stop} response, ${label}, whole`, async () => {
          const scenario = scenarioFor(stop, withToolCall);
          await checkProviderStoppedRun((counted) =>
            countedWhole(builders.whole(scenario), counted),
          );
        });
        it(`fails the run typed on a ${stop} response, ${label}, streamed`, async () => {
          const scenario = scenarioFor(stop, withToolCall);
          await checkProviderStoppedRun((counted) =>
            countedStream(builders.streamed(scenario), counted),
          );
        });
      }
    }

    const noTerminalSignal = fixtures.noTerminalSignal;
    if (noTerminalSignal !== 'not-applicable') {
      for (const withToolCall of [false, true]) {
        it(`fails the run typed on a stream with no terminal signal, ${withToolCall ? 'with a tool call' : 'text only'}`, async () => {
          const scenario = scenarioFor('no-terminal-signal', withToolCall);
          await checkProviderStoppedRun((counted) =>
            countedStream(noTerminalSignal(scenario), counted),
          );
        });
      }
    }

    const invalidToolArguments = fixtures.invalidToolArguments;
    if (invalidToolArguments !== 'not-applicable') {
      it('never runs a tool whose arguments are not valid JSON, whole', async () => {
        const scenario = scenarioFor('tool-calls', true);
        await checkProviderInvalidToolArguments((counted) =>
          countedWhole(invalidToolArguments(scenario), counted),
        );
      });
    }
  });
}
