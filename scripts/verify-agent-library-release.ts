import { $ } from 'bun';
import { appendFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { z } from 'zod';
import { catalog } from '../package.json';
import { verifyInstalledBackchannel } from '../packages/backchannel/scripts/verify-installed.ts';
import { verifyInstalledBureauSdk } from '../packages/bureau-sdk/scripts/verify-installed.ts';
import { verifyInstalledCredentials } from '../packages/credentials/scripts/verify-installed.ts';
import { verifyInstalledModelConnections } from '../packages/model-connections/scripts/verify-installed.ts';
import { verifyInstalledAnthropic } from '../packages/operative-anthropic/scripts/verify-installed.ts';
import { verifyInstalledCodex } from '../packages/operative-codex/scripts/verify-installed.ts';
import { verifyInstalledGemini } from '../packages/operative-gemini/scripts/verify-installed.ts';
import { verifyInstalledOperative } from '../packages/operative/scripts/verify-installed.ts';
import { verifyInstalledWorkerHost } from '../packages/worker-host/scripts/verify-installed.ts';
import { sveltePlugin } from '../testing/testing/src/svelte-plugin.ts';
import { withWorker } from '../testing/workerd/src/index.ts';
import {
  candidateReceiptSchema,
  checkCandidateArchive,
  expectedArchiveOf,
  integrityOf,
  packFromCommit,
  readSourceSha,
} from './agent-library-candidate.ts';
import { typeCheckEntryPoints } from './agent-library-consumer.ts';
import { libraryManifests, releaseEntries } from './agent-library-release-entries.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';
import { oldestAcceptedInstalls, openReleaseRange } from './release-ranges.ts';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    pack: { type: 'string' },
    receipt: { type: 'string' },
    outdir: { type: 'string' },
  },
});
const library = z
  .enum([
    'api-key-settings',
    'armorer',
    'backchannel',
    'backchannel-mcp',
    'backchannel-svelte',
    'billing',
    'bungalow',
    'bureau-sdk',
    'chatgpt-sign-in',
    'codex-app-server',
    'connected-apps',
    'conversationalist',
    'credentials',
    'cryptography',
    'hoard',
    'mcp',
    'model-connections',
    'operative',
    'operative-anthropic',
    'operative-codex',
    'operative-gemini',
    'operative-openai',
    'operative-openrouter',
    'storage',
    'storage-cloudflare',
    'storage-d1',
    'storage-postgres',
    'velveteen',
    'web-push',
    'worker-host',
    'workerd-testing',
  ])
  .parse(positionals[0]);
const tarballs = positionals.slice(1).map((file) => resolve(file));

// A local candidate (COR-3240): `--pack <version>` packs it from the commit of a clean tree into
// `--outdir` and, once it has passed every check, writes its receipt beside it. `--receipt` checks an
// archive against a receipt written earlier.
if (
  (values.pack !== undefined || values.receipt !== undefined) &&
  library !== 'model-connections'
) {
  throw new Error('--pack and --receipt are only wired for model-connections');
}
if (values.outdir !== undefined && values.pack === undefined) {
  throw new Error('--outdir only names where --pack writes');
}
let receipt =
  values.receipt === undefined
    ? undefined
    : candidateReceiptSchema.parse(await Bun.file(resolve(values.receipt)).json());
let sourceSha = receipt === undefined ? undefined : await readSourceSha();
const candidateDirectory = resolve(
  values.outdir ?? join(import.meta.dir, '../tmp/model-connections-candidate'),
);
const receiptFile = join(candidateDirectory, 'candidate.json');
if (values.pack !== undefined) {
  if (tarballs.length > 0 || receipt !== undefined) {
    throw new Error('--pack makes its own archive: pass no tarball and no --receipt');
  }
  sourceSha = await readSourceSha();
  const tarball = join(candidateDirectory, `lostgradient-model-connections-${values.pack}.tgz`);
  // An earlier run's files must not outlive a run that is refused. Only these two are this
  // command's to remove: `--outdir` may hold other files.
  await rm(receiptFile, { force: true });
  await rm(tarball, { force: true });
  await packFromCommit({
    sourceSha,
    library,
    version: values.pack,
    destination: candidateDirectory,
  });
  tarballs.push(tarball);
  receipt = {
    name: libraryManifests[library].name,
    version: values.pack,
    sourceSha,
    integrity: await integrityOf(tarball),
    published: false,
  };
}
if (tarballs.length < 1 || tarballs.length > 4) {
  throw new Error('Pass the package tarball and optionally its unpublished dependency tarballs');
}
// Every archive these consumers install is scanned before it is installed.
if (library === 'model-connections' || library === 'credentials') {
  for (const [index, tarball] of tarballs.entries()) {
    await checkCandidateArchive(
      index === 0
        ? {
            tarball,
            name: libraryManifests[library].name,
            exportKeys: Object.keys(releaseEntries[library]),
            receipt,
            sourceSha,
          }
        : { tarball, ...(await expectedArchiveOf(tarball)) },
    );
  }
}

// Protokit published `@lostgradient/mcp` up to 0.2.6 before Corvidae took the package over. The
// release lists every entry point the new version no longer ships, so the owner sees what dropped.
const previousMcpVersion = '0.2.6';

/** Fails when a dependent installed its own copy of `@lostgradient/storage`. */
async function assertSingleStorage(root: string, dependents: string[]): Promise<void> {
  for (const nested of dependents) {
    const copy = join(
      root,
      'node_modules/@lostgradient',
      nested,
      'node_modules/@lostgradient/storage',
    );
    if (await Bun.file(join(copy, 'package.json')).exists()) {
      throw new Error(`${nested} installed its own copy of @lostgradient/storage`);
    }
  }
}

/** Reports the entry points of an earlier release that this release no longer exports. */
async function reportRemovedEntryPoints(
  directory: string,
  name: string,
  current: Record<string, unknown>,
): Promise<string[]> {
  // The directory sits outside the repository: npm reads the repository's overrides otherwise.
  const registry = await $`npm view ${name}@${previousMcpVersion} exports --json --prefer-online`
    .cwd(directory)
    .quiet()
    .nothrow();
  if (registry.exitCode !== 0) {
    throw new Error(
      `Could not read ${name}@${previousMcpVersion} from the registry: ${registry.stderr.toString()}`,
    );
  }
  const parsed: unknown = JSON.parse(registry.stdout.toString());
  const published = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown>;
  const removed = Object.keys(published).filter((entry) => !Object.hasOwn(current, entry));
  const report = removed.length
    ? `${name}@${previousMcpVersion} export subpaths this release no longer ships: ${removed.join(', ')}`
    : `${name} still ships every export subpath of ${previousMcpVersion}`;
  process.stdout.write(report + '\n');
  const summary = rootScriptEnvironment()['GITHUB_STEP_SUMMARY'];
  if (summary) await appendFile(summary, report + '\n');
  return removed;
}

/** What the output-limit control varies by provider: its imports, its options and its own field. */
const outputLimitProviders = {
  'operative-openrouter': {
    imports: `import {
    createOpenRouterProvider as createProvider,
    createOpenRouterProviderStream as createProviderStream,
    isOpenRouterOutputLimitError as isOutputLimitError,
  } from '@lostgradient/operative-openrouter';`,
    options: `{ model: 'anthropic/claude-opus-4.5', apiKey: 'sk-or-test', fetch }`,
    field: `strictEqual(limited.result.error.cause.nativeFinishReason, 'max_tokens', mode + ' capped final');`,
  },
  'operative-openai': {
    imports: `import OpenAI from 'openai';
  import {
    createOpenAIProvider as createProvider,
    createOpenAIProviderStream as createProviderStream,
    isOpenAIOutputLimitError as isOutputLimitError,
  } from '@lostgradient/operative-openai';`,
    options: `{ model: 'gpt-4.1', client: new OpenAI({ apiKey: 'sk-test', fetch, maxRetries: 0 }) }`,
    field: `strictEqual(limited.result.error.cause.responseId, 'gen-capped', mode + ' capped final');`,
  },
} as const;

/**
 * COR-3028: the installed provider, through an installed Operative agent and the real OpenAI SDK
 * over a fake `fetch`, runs a tool round and then meets a final response stopped at the
 * output-token limit, whole and streamed. The run must fail typed with the tool run once, and the
 * paired `stop` control must return its summary.
 */
const outputLimitControl = (
  provider: (typeof outputLimitProviders)[keyof typeof outputLimitProviders],
) => `
  import { deepStrictEqual, ok, strictEqual } from 'node:assert';
  import { createTool } from 'armorer';
  import { z } from 'zod';
  import { createAgent, withStreaming } from '@lostgradient/operative';
  ${provider.imports}

  const usage = { prompt_tokens: 20, completion_tokens: 12000, total_tokens: 12020 };
  const completion = (id, message, finish_reason, native_finish_reason) => ({
    id,
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason, native_finish_reason }],
    usage,
  });
  const toolRound = completion(
    'gen-tool',
    {
      content: null,
      tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'record_note', arguments: '{"note":"first"}' } },
      ],
    },
    'tool_calls',
    'tool_use',
  );
  const stopped = completion('gen-stop', { content: 'The handoff summary.' }, 'stop', 'end_turn');
  const capped = completion('gen-capped', { content: null }, 'length', 'max_tokens');

  function events(body) {
    const [choice] = body.choices;
    const chunks = [];
    if (choice.message.content) {
      chunks.push({ id: body.id, choices: [{ index: 0, delta: { content: choice.message.content } }] });
    }
    for (const [index, call] of (choice.message.tool_calls ?? []).entries()) {
      chunks.push({ id: body.id, choices: [{ index: 0, delta: { tool_calls: [{ index, ...call }] } }] });
    }
    chunks.push({
      id: body.id,
      choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason, native_finish_reason: choice.native_finish_reason }],
      usage: body.usage,
    });
    return chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\\n\\n').join('') + 'data: [DONE]\\n\\n';
  }

  function serving(bodies) {
    const queue = [...bodies];
    return async (_input, init) => {
      const body = queue.shift();
      if (body === undefined) throw new Error('the fake fetch ran out of completions');
      if (JSON.parse(String(init?.body)).stream !== true) return Response.json(body);
      return new Response(events(body), { headers: { 'content-type': 'text/event-stream' } });
    };
  }

  const modes = {
    whole: (fetch) => createProvider(${provider.options}),
    streamed: (fetch) => withStreaming(createProviderStream(${provider.options})),
  };

  async function run(generate) {
    const notes = [];
    const recordNote = createTool({
      name: 'record_note',
      description: 'Records a note',
      input: z.object({ note: z.string() }),
      execute: async ({ note }) => {
        notes.push(note);
        return 'noted';
      },
    });
    const agent = createAgent({ generate, tools: { record_note: recordNote } });
    return { result: await agent.run('Write the handoff.').result(), notes };
  }

  for (const [mode, provider] of Object.entries(modes)) {
    const control = await run(provider(serving([toolRound, stopped])));
    strictEqual(control.result.finishReason, 'stop-condition', mode + ' stop control');
    strictEqual(control.result.content, 'The handoff summary.', mode + ' stop control');
    deepStrictEqual(control.notes, ['first'], mode + ' stop control');

    const limited = await run(provider(serving([toolRound, capped])));
    strictEqual(limited.result.finishReason, 'error', mode + ' capped final');
    ok(isOutputLimitError(limited.result.error?.cause), mode + ' capped final is typed');
    ${provider.field}
    deepStrictEqual(limited.notes, ['first'], mode + ' capped final');
    // The discarded response's tokens still count toward the run, beside the tool round's.
    strictEqual(limited.result.usage.completion, 24000, mode + ' capped final usage');
  }
`;

/**
 * COR-3029: the provider's installed stop and usage contract, through an installed Operative agent
 * and the real OpenAI SDK over a fake `fetch`, whole and streamed. `providerImports` imports the
 * provider and defines `modes`: a `whole` and a `streamed` function from a `fetch` to a generate
 * function. `extraScenarios` runs after the shared ones with `run`, `serving`, `wire` and `toolCall`
 * in scope.
 */
function chatCompletionsScenarios(providerImports: string, extraScenarios: string): string {
  return `
  import { deepStrictEqual, ok, strictEqual } from 'node:assert';
  import { createTool } from 'armorer';
  import { z } from 'zod';
  import { createAgent, withStreaming } from '@lostgradient/operative';
  ${providerImports}

  const wireUsage = (prompt, completion) => ({
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
  });
  const toolCall = (id, args) => ({
    id,
    type: 'function',
    function: { name: 'record_note', arguments: args },
  });
  const wire = (message, finish_reason, usage, extra = {}) => ({
    id: 'chatcmpl-release',
    object: 'chat.completion',
    created: 1,
    model: 'release-model',
    choices: [{ index: 0, message: { role: 'assistant', content: null, ...message }, finish_reason, ...extra }],
    ...(usage === undefined ? {} : { usage }),
  });
  const toolRound = wire({ tool_calls: [toolCall('call_round', '{"note":"first"}')] }, 'tool_calls', wireUsage(10, 5));

  // The body's choice as the chunks of a stream. A stream with no terminal chunk ends after its
  // deltas, with no finish reason.
  function events(body, terminal = true) {
    const [choice] = body.choices;
    const chunks = [];
    if (choice.message.content) {
      chunks.push({ id: body.id, choices: [{ index: 0, delta: { content: choice.message.content } }] });
    }
    for (const [index, call] of (choice.message.tool_calls ?? []).entries()) {
      chunks.push({ id: body.id, choices: [{ index: 0, delta: { tool_calls: [{ index, ...call }] } }] });
    }
    if (terminal) {
      chunks.push({
        id: body.id,
        choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason, ...(choice.error === undefined ? {} : { error: choice.error }) }],
        ...(body.usage === undefined ? {} : { usage: body.usage }),
      });
    }
    return chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\\n\\n').join('') + 'data: [DONE]\\n\\n';
  }

  function serving(bodies, terminal = true) {
    const queue = [...bodies];
    return async (_input, init) => {
      const body = queue.shift();
      if (body === undefined) throw new Error('the fake fetch ran out of completions');
      if (JSON.parse(String(init?.body)).stream !== true) return Response.json(body);
      return new Response(events(body, terminal), { headers: { 'content-type': 'text/event-stream' } });
    };
  }

  async function run(generate) {
    const notes = [];
    const recordNote = createTool({
      name: 'record_note',
      description: 'Records a note',
      input: z.object({ note: z.string() }),
      execute: async ({ note }) => {
        notes.push(note);
        return 'noted';
      },
    });
    const agent = createAgent({ generate, tools: { record_note: recordNote } });
    return { result: await agent.run('Go.').result(), notes };
  }

  const causeOf = ({ result }) => result.error?.cause;
  const filtered = wire(
    { content: 'Partial answer', tool_calls: [toolCall('call_filtered', '{"note":"filtered"}')] },
    'content_filter',
    wireUsage(20, 7),
  );

  for (const [mode, provider] of Object.entries(modes)) {
    // A response the content filter stopped fails typed, and its tool call does not run.
    const stopped = await run(provider(serving([filtered])));
    strictEqual(stopped.result.finishReason, 'error', mode + ' content filter');
    strictEqual(causeOf(stopped)?.name, 'ProviderContractError', mode + ' content filter is typed');
    strictEqual(causeOf(stopped).stop, 'content-filter', mode + ' content filter stop');
    deepStrictEqual(stopped.notes, [], mode + ' content filter runs no tool');

    // The discarded response's billed usage is in the run's usage, beside the tool round's.
    strictEqual(stopped.result.usage.prompt, 20, mode + ' discarded usage');
    strictEqual(stopped.result.usage.completion, 7, mode + ' discarded usage');
    const afterRound = await run(provider(serving([toolRound, filtered])));
    deepStrictEqual(afterRound.notes, ['first'], mode + ' tool round runs once');
    strictEqual(afterRound.result.usage.prompt, 30, mode + ' usage sums the round and the discard');
    strictEqual(afterRound.result.usage.completion, 12, mode + ' usage sums the round and the discard');

    // A stream with no terminal chunk, or a response with no choice, fails typed.
    const cutOff = await run(
      provider(
        mode === 'streamed'
          ? serving([wire({ content: 'Cut off' }, 'stop', wireUsage(20, 7))], false)
          : serving([{ ...wire({}, 'stop'), choices: [] }]),
      ),
    );
    strictEqual(cutOff.result.finishReason, 'error', mode + ' no terminal chunk');
    strictEqual(causeOf(cutOff)?.name, 'ProviderContractError', mode + ' no terminal chunk is typed');
    strictEqual(causeOf(cutOff).reason, 'no-terminal-signal', mode + ' no terminal chunk reason');
  }

  // A whole response whose tool arguments are not JSON fails typed and runs no tool.
  const unparseable = await run(
    modes.whole(serving([wire({ tool_calls: [toolCall('call_bad', '{"note": oops}')] }, 'tool_calls', wireUsage(20, 7))])),
  );
  strictEqual(unparseable.result.finishReason, 'error', 'unparseable arguments');
  strictEqual(causeOf(unparseable)?.name, 'ToolCallParseError', 'unparseable arguments are typed');
  deepStrictEqual(unparseable.notes, [], 'unparseable arguments run no tool');
  strictEqual(unparseable.result.usage.completion, 7, 'unparseable arguments keep the usage');

  ${extraScenarios}
`;
}

const openAiScenarios = chatCompletionsScenarios(
  `
  import OpenAI from 'openai';
  import { createOpenAIProvider, createOpenAIProviderStream } from '@lostgradient/operative-openai';

  const client = (fetch) => new OpenAI({ apiKey: 'sk-release', fetch, maxRetries: 0 });
  const modes = {
    whole: (fetch) => createOpenAIProvider({ model: 'gpt-4o', client: client(fetch) }),
    streamed: (fetch) => withStreaming(createOpenAIProviderStream({ model: 'gpt-4o', client: client(fetch) })),
  };
  `,
  '',
);

const openRouterScenarios = chatCompletionsScenarios(
  `
  import { createOpenRouterProvider, createOpenRouterProviderStream } from '@lostgradient/operative-openrouter';

  const modes = {
    whole: (fetch) => createOpenRouterProvider({ model: 'anthropic/claude-sonnet-4.5', apiKey: 'sk-or-release', fetch }),
    streamed: (fetch) =>
      withStreaming(createOpenRouterProviderStream({ model: 'anthropic/claude-sonnet-4.5', apiKey: 'sk-or-release', fetch })),
  };
  `,
  `
  // An error OpenRouter puts on the choice fails the run with what the vendor said and the usage.
  for (const [mode, provider] of Object.entries(modes)) {
    const failing = wire({ content: 'Partial answer' }, 'error', wireUsage(20, 7), {
      error: { code: 502, message: 'Upstream provider unavailable' },
    });
    const errored = await run(provider(serving([failing])));
    strictEqual(errored.result.finishReason, 'error', mode + ' choice error');
    ok(String(causeOf(errored)?.message).includes('Upstream provider unavailable'), mode + ' choice error names the vendor message');
    strictEqual(errored.result.usage.completion, 7, mode + ' choice error keeps the usage');
    deepStrictEqual(errored.notes, [], mode + ' choice error runs no tool');
  }
  `,
);

/**
 * COR-3129: the Responses provider and its ChatGPT plan mode, through an installed Operative agent
 * and the real OpenAI SDK over a fake `fetch`: a whole and a streamed turn with an API key, the same
 * two on a plan (which always streams) with the bearer token and `store: false` on the wire, and a
 * 429 usage limit that fails the run typed after exactly one request.
 */
const openAiResponsesScenarios = `
  import { ok, strictEqual } from 'node:assert';
  import OpenAI from 'openai';
  import { createAgent, withStreaming } from '@lostgradient/operative';
  import {
    createOpenAIResponsesProvider,
    createOpenAIResponsesProviderStream,
    isOpenAIPlanError,
  } from '@lostgradient/operative-openai';

  const message = (text) => ({
    type: 'message',
    id: 'msg_release',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  });
  const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
  const completed = (text) => ({
    id: 'resp_release',
    object: 'response',
    created_at: 1,
    status: 'completed',
    model: 'gpt-5',
    output: [message(text)],
    usage,
  });
  const events = (text) =>
    [
      { type: 'response.output_text.delta', output_index: 0, delta: text },
      { type: 'response.output_item.done', output_index: 0, item: message(text) },
      { type: 'response.completed', response: completed(text) },
    ]
      .map((event) => 'event: ' + event.type + '\\ndata: ' + JSON.stringify(event) + '\\n\\n')
      .join('');

  /** A fetch that records each request and answers it with \`answer\`. */
  function recording(answer) {
    const requests = [];
    const fetch = async (input, init) => {
      const request = new Request(input, init);
      requests.push({
        authorization: request.headers.get('authorization'),
        body: JSON.parse(await request.text()),
      });
      return answer(requests.at(-1).body);
    };
    return { requests, fetch };
  }
  const answering = (text) => (body) =>
    body.stream === true
      ? new Response(events(text), { headers: { 'content-type': 'text/event-stream' } })
      : Response.json(completed(text));
  const client = (fetch) =>
    new OpenAI({ apiKey: 'sk-release', fetch, maxRetries: 0, baseURL: 'https://release.invalid/v1' });
  const content = async (generate) => (await createAgent({ generate }).run('Go.').result()).content;
  const token = () => 'plan-token-release';

  // An API key: the whole turn is one JSON response, the streamed turn one event stream.
  const whole = recording(answering('whole answer'));
  strictEqual(
    await content(createOpenAIResponsesProvider({ model: 'gpt-5', client: client(whole.fetch) })),
    'whole answer',
  );
  strictEqual(whole.requests.length, 1, 'the whole turn is one request');
  strictEqual(whole.requests[0].body.store, false, 'the whole turn is stateless');
  ok(whole.requests[0].body.stream !== true, 'the whole turn does not stream');
  const streamed = recording(answering('streamed answer'));
  strictEqual(
    await content(
      withStreaming(createOpenAIResponsesProviderStream({ model: 'gpt-5', client: client(streamed.fetch) })),
    ),
    'streamed answer',
  );
  strictEqual(streamed.requests[0].body.stream, true, 'the streamed turn streams');
  strictEqual(streamed.requests[0].body.store, false, 'the streamed turn is stateless');

  // A plan: the token is the request's bearer, the request is stateless, and it always streams.
  const plan = recording(answering('plan answer'));
  strictEqual(
    await content(createOpenAIResponsesProvider({ model: 'gpt-5', token, client: client(plan.fetch) })),
    'plan answer',
  );
  strictEqual(
    await content(
      withStreaming(createOpenAIResponsesProviderStream({ model: 'gpt-5', token, client: client(plan.fetch) })),
    ),
    'plan answer',
  );
  strictEqual(plan.requests.length, 2, 'each plan turn is one request');
  for (const request of plan.requests) {
    strictEqual(request.authorization, 'Bearer plan-token-release', 'the plan token is the bearer');
    strictEqual(request.body.store, false, 'a plan request is stateless');
    strictEqual(request.body.stream, true, 'a plan request streams');
  }

  // A usage limit fails the run typed and is never retried.
  for (const [mode, build] of [
    ['whole', (fetch) => createOpenAIResponsesProvider({ model: 'gpt-5', token, client: client(fetch) })],
    [
      'streamed',
      (fetch) => withStreaming(createOpenAIResponsesProviderStream({ model: 'gpt-5', token, client: client(fetch) })),
    ],
  ]) {
    const limited = recording(() =>
      Response.json(
        { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Usage limit reached', type: 'usage_limit' } },
        { status: 429 },
      ),
    );
    const result = await createAgent({ generate: build(limited.fetch) }).run('Go.').result();
    strictEqual(result.finishReason, 'error', mode + ' usage limit fails the run');
    ok(isOpenAIPlanError(result.error?.cause), mode + ' usage limit is a plan error');
    strictEqual(result.error.cause.kind, 'usage-limit', mode + ' usage limit kind');
    strictEqual(limited.requests.length, 1, mode + ' usage limit is sent once');
  }
`;

/** Fails unless the consumer holds exactly one installed copy of the package. */
async function assertSingleInstalledCopy(root: string, name: string): Promise<void> {
  const copies = await Array.fromAsync(
    new Bun.Glob(`**/node_modules/${name}/package.json`).scan({ cwd: root, dot: true }),
  );
  if (copies.length !== 1) {
    throw new Error(
      `Expected one installed copy of ${name}, found ${copies.length}: ${copies.join(', ')}`,
    );
  }
}

const consumer = await mkdtemp(join(tmpdir(), 'corvidae-agent-library-consumer-'));
try {
  await Bun.write(join(consumer, 'package.json'), '{"private":true,"type":"module"}');
  // Model connections installs its own archive first: the rest is its optional integration, which
  // its check installs only after showing that the package works without it.
  const installedFirst = library === 'model-connections' ? tarballs.slice(0, 1) : tarballs;
  // The oldest of each of our packages the tarball accepts, not the newest npm would choose.
  const oldest = oldestAcceptedInstalls(
    await $`tar -xOzf ${tarballs[0] ?? ''} package/package.json`.json(),
    tarballs,
  );
  await $`npm install --ignore-scripts --no-audit --no-fund ${[...installedFirst, ...oldest]}`.cwd(
    consumer,
  );
  const packageName = libraryManifests[library].name;
  if (
    library === 'armorer' &&
    !(await Bun.file(join(consumer, 'node_modules', packageName, 'CHANGELOG.md')).exists())
  ) {
    throw new Error('The installed Armorer package is missing its changelog');
  }
  const specifiers = Object.keys(releaseEntries[library]).map(
    (entry) => packageName + entry.slice(1),
  );
  // The provider libraries and Operative must run against the one installed Operative: a second
  // copy has its own error classes and its own loop, and a scenario would test the wrong one.
  if (
    library === 'operative' ||
    library === 'operative-anthropic' ||
    library === 'operative-codex' ||
    library === 'operative-gemini' ||
    library === 'operative-openai' ||
    library === 'operative-openrouter'
  ) {
    await assertSingleInstalledCopy(consumer, '@lostgradient/operative');
  }
  if (library === 'model-connections') {
    await verifyInstalledModelConnections(consumer, tarballs[0] ?? '', tarballs.slice(1));
  } else if (library === 'bureau-sdk') {
    await assertSingleInstalledCopy(consumer, '@lostgradient/backchannel');
    await verifyInstalledBureauSdk(consumer);
  } else if (library === 'hoard') {
    // The installed package presigns an upload without the network, in Node and in Bun. It imports
    // `node:crypto`, which a Worker reaches through `nodejs_compat`, so it has no browser build.
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { ok, strictEqual } from 'node:assert';
      import { createSigV4Presigner, presignObjectUpload } from '@lostgradient/hoard';

      for (const specifier of ${JSON.stringify(specifiers)}) {
        await import(specifier);
      }
      const presigner = createSigV4Presigner({
        endpoint: 'https://account.r2.cloudflarestorage.com',
        region: 'auto',
        accessKeyId: 'release-smoke',
        secretAccessKey: 'release-smoke',
        bucket: 'release-smoke',
        now: () => new Date('2026-01-01T00:00:00Z'),
      });
      const url = new URL(presignObjectUpload(presigner, 'smoke.txt', { contentType: 'text/plain' }));
      strictEqual(url.pathname, '/release-smoke/smoke.txt');
      ok(url.searchParams.get('X-Amz-Signature'));
    `,
    );
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
  } else if (library === 'bungalow') {
    // Bungalow shares Hoard's types with its callers, so it depends on a range that accepts the one
    // installed Hoard and ships no copy of Hoard's source.
    const installedRoot = join(consumer, 'node_modules/@lostgradient');
    const bungalowManifest = (await Bun.file(
      join(installedRoot, 'bungalow/package.json'),
    ).json()) as {
      dependencies?: Record<string, string>;
    };
    const hoardManifest = (await Bun.file(join(installedRoot, 'hoard/package.json')).json()) as {
      version: string;
    };
    const expectedHoard = openReleaseRange(hoardManifest.version);
    const declaredHoard = bungalowManifest.dependencies?.['@lostgradient/hoard'];
    if (declaredHoard !== expectedHoard) {
      throw new Error(`Bungalow depends on Hoard ${declaredHoard}, not ${expectedHoard}`);
    }
    if (
      await Bun.file(
        join(installedRoot, 'bungalow/node_modules/@lostgradient/hoard/package.json'),
      ).exists()
    ) {
      throw new Error('Bungalow installed its own copy of @lostgradient/hoard');
    }
    const inlinedHoard = await Array.fromAsync(
      new Bun.Glob('dist/internal/hoard/**').scan({ cwd: join(installedRoot, 'bungalow') }),
    );
    if (inlinedHoard.length > 0) throw new Error('Bungalow ships a copy of Hoard');
    const verificationFile = join(consumer, 'verify.test.ts');
    await Bun.write(
      verificationFile,
      `
      import { expect, test } from 'bun:test';
      import { existsSync } from 'node:fs';
      import { dirname } from 'node:path';
      import { openTemporaryBungalow } from '@lostgradient/bungalow';
      import { checkBungalow } from '@lostgradient/bungalow/conformance';

      test('the installed package opens and cleans up a local home', async () => {
        const home = await openTemporaryBungalow({ name: 'release-smoke' });
        if (home.database.kind !== 'sqlite') {
          home.close();
          throw new Error('Local Bungalow did not expose a SQLite location');
        }
        const root = dirname(home.database.path);
        try {
          expect(typeof checkBungalow).toBe('function');
          expect(existsSync(root)).toBe(true);
        } finally {
          home.close();
        }
        expect(existsSync(root)).toBe(false);
      });
    `,
    );
    const testRunner = join(import.meta.dir, 'bun-test.ts');
    await $`bun ${testRunner} ${verificationFile}`;
    // The installed package on Node: every entry imports, a local home opens on the portable lock
    // and refuses a second holder, the default lock names the fix, and the conformance suite runs.
    const nodeVerificationFile = join(consumer, 'verify-node.mjs');
    await Bun.write(
      nodeVerificationFile,
      `
      import { ok, strictEqual } from 'node:assert';
      import { mkdtempSync, rmSync } from 'node:fs';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import {
        BungalowLockedError,
        BungalowUnsupportedError,
        acquirePortableLock,
        openLocalBungalow,
      } from '@lostgradient/bungalow';
      import { checkRootLock } from '@lostgradient/bungalow/conformance';

      strictEqual(typeof globalThis.Bun, 'undefined');
      const root = mkdtempSync(join(tmpdir(), 'bungalow-release-smoke-'));
      try {
        const home = await openLocalBungalow({ name: 'release-smoke', root, acquireLock: acquirePortableLock });
        try {
          await openLocalBungalow({ name: 'release-smoke', root, acquireLock: acquirePortableLock });
          throw new Error('A second holder was admitted');
        } catch (error) {
          ok(error instanceof BungalowLockedError);
        } finally {
          home.close();
        }
        try {
          await openLocalBungalow({ name: 'release-smoke', root });
          throw new Error('The default lock opened on Node');
        } catch (error) {
          ok(error instanceof BungalowUnsupportedError);
        }
        await checkRootLock(acquirePortableLock);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    `,
    );
    await $`node ${nodeVerificationFile}`.cwd(consumer);
  } else if (library === 'workerd-testing') {
    // The installed helper bundles a Worker with Bun and runs it under workerd, so one bun test
    // starts a Worker and asserts its response.
    await Bun.write(
      join(consumer, 'worker.ts'),
      "export default { fetch: () => new Response('installed worker') };",
    );
    const verificationFile = join(consumer, 'verify.test.ts');
    await Bun.write(
      verificationFile,
      `
      import { expect, test } from 'bun:test';
      import { WORKERD_COMPATIBILITY_DATE, withWorker } from '@lostgradient/workerd-testing';

      test('the installed package starts a Worker and returns its response', async () => {
        expect(WORKERD_COMPATIBILITY_DATE).toMatch(/^\\d{4}-\\d{2}-\\d{2}$/);
        // Miniflare resolves the Worker's module path against the working directory, and the
        // verifier runs from the repository while this consumer sits outside it.
        process.chdir(import.meta.dir);
        const body = await withWorker(
          { entry: new URL('./worker.ts', import.meta.url).pathname },
          async ({ dispatchFetch }) => (await dispatchFetch('https://example.test/')).text(),
        );
        expect(body).toBe('installed worker');
      });
    `,
    );
    await $`bun ${join(import.meta.dir, 'bun-test.ts')} ${verificationFile}`;
    // The runner loads its in-isolate files by path, so the installed package must ship them: one
    // suite runs inside workerd and reports its case back to this host file.
    await Bun.write(
      join(consumer, 'installed.workerd-suite.ts'),
      `
      import { expect, test } from 'bun:test';
      import { env } from 'cloudflare:workers';
      import { runInDurableObject } from '@lostgradient/workerd-testing/runtime';

      test('runs inside the installed runner', () => {
        expect(1 + 1).toBe(2);
      });

      test('runs a callback inside a Durable Object through the installed runtime subpath', async () => {
        const namespace = env.COUNTER as {
          idFromName(name: string): unknown;
          get(id: unknown): { fetch(input: string): Promise<Response> };
        };
        const stub = namespace.get(namespace.idFromName('installed'));
        await stub.fetch('https://example.test/');
        const count = await runInDurableObject<{ count: number }, number>(
          stub,
          (instance) => instance.count,
        );
        expect(count).toBe(1);
      });
    `,
    );
    await Bun.write(
      join(consumer, 'counter.ts'),
      `
      export class Counter {
        count = 0;

        fetch(): Response {
          this.count += 1;
          return new Response(String(this.count));
        }
      }
    `,
    );
    const runnerVerificationFile = join(consumer, 'runner.integration.test.ts');
    await Bun.write(
      runnerVerificationFile,
      `
      import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

      process.chdir(import.meta.dir);
      await runSuiteInWorkerd({
        suite: new URL('./installed.workerd-suite.ts', import.meta.url).pathname,
        durableObjects: { COUNTER: 'Counter' },
        durableObjectClasses: { Counter: new URL('./counter.ts', import.meta.url).pathname },
      });
    `,
    );
    await $`bun ${join(import.meta.dir, 'bun-test.ts')} ${runnerVerificationFile}`;
  } else if (library === 'backchannel') {
    // The installed layer serves an operation over JSON-RPC, the generator loads, and the browser
    // entries bundle without a Node or Bun API.
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { deepStrictEqual, strictEqual } from 'node:assert';
      import { createOperationHandler, defineOperation } from '@lostgradient/backchannel';
      import { createOperationClientSources } from '@lostgradient/backchannel/generator';
      import { z } from 'zod';

      for (const specifier of ${JSON.stringify(specifiers)}) {
        await import(specifier);
      }
      strictEqual(typeof createOperationClientSources, 'function');

      const echo = defineOperation({
        name: 'probe.echo',
        mcpExposable: false,
        summary: 'Echo a message',
        destructive: false,
        inputSchema: z.object({ message: z.string() }),
        outputSchema: z.object({ message: z.string() }),
        access: { kind: 'public' },
        transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
        unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
        invoke: async ({ input }) => ({ message: input.message }),
      });
      const handler = createOperationHandler({ operations: [echo], host: {} });
      const response = await handler(
        new Request('http://localhost/jsonrpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'probe.echo', params: { message: 'hello' } }),
        }),
      );
      deepStrictEqual(await response.json(), { jsonrpc: '2.0', result: { message: 'hello' }, id: 1 });
    `,
    );
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
    await assertSingleStorage(consumer, ['credentials']);

    const semanticSpecifier = packageName + '/semantic-events';
    const semanticLeaf = join(consumer, 'node_modules', packageName, 'dist/semantic-events.js');
    const semanticImports = new Bun.Transpiler({ loader: 'js' }).scanImports(
      await Bun.file(semanticLeaf).text(),
    );
    if (semanticImports.some(({ path }) => path !== 'zod')) {
      throw new Error('The installed semantic event schema must depend only on Zod');
    }
    const semanticVerificationFile = join(consumer, 'verify-semantic-events.mjs');
    await Bun.write(
      semanticVerificationFile,
      `
      import { deepStrictEqual, notStrictEqual, ok, strictEqual } from 'node:assert';
      import { readFile } from 'node:fs/promises';
      import {
        compareSemanticEventOrder,
        SemanticEventIdentitySchema,
        SemanticEventSchema,
        semanticEventKey,
        semanticObservationKey,
      } from ${JSON.stringify(semanticSpecifier)};

      const packageDirectory = new URL('./node_modules/' + ${JSON.stringify(packageName)} + '/', import.meta.url);
      const readme = await readFile(new URL('README.md', packageDirectory), 'utf8');
      async function readFixture(name) {
        const path = 'src/__fixtures__/' + name + '-v1.json';
        ok(readme.includes('](' + path + ')'), 'Missing installed README fixture link to ' + path);
        return JSON.parse(await readFile(new URL(path, packageDirectory), 'utf8'));
      }
      const events = await readFixture('semantic-events');
      const outcomes = await readFixture('semantic-event-outcomes');
      const first = events[0];
      const second = events[1];
      for (const event of events) {
        const retransmission = SemanticEventSchema.parse(JSON.parse(JSON.stringify(event)));
        deepStrictEqual(retransmission, event);
        deepStrictEqual(SemanticEventIdentitySchema.parse(retransmission.identity), event.identity);
        strictEqual(semanticEventKey('producer', retransmission), semanticEventKey('producer', event));
      }
      strictEqual(first.phase, 'provisional');
      strictEqual(second.phase, 'committed');
      strictEqual(semanticObservationKey('producer', first), semanticObservationKey('producer', second));
      notStrictEqual(semanticEventKey('producer', first), semanticEventKey('producer', second));
      ok(compareSemanticEventOrder(first, second) < 0);
      strictEqual(SemanticEventSchema.safeParse({ ...first, version: 2 }).success, false);
      strictEqual(SemanticEventSchema.safeParse({
        ...first,
        observation: { ...first.observation, content: 'excluded content' },
      }).success, false);
      for (const [kind, observations] of [['tool', outcomes.tools], ['approval', outcomes.approvals]]) {
        for (const observation of observations) {
          deepStrictEqual(SemanticEventSchema.parse({ ...first, kind, observation }).observation, observation);
        }
      }
      console.log('Installed semantic event and identity schemas verified against both packaged fixtures.');
    `,
    );
    await $`node ${semanticVerificationFile}`.cwd(consumer);
    await $`bun ${semanticVerificationFile}`.cwd(consumer);

    const revision2Specifier = packageName + '/semantic-events-v2';
    const revision2Leaf = join(consumer, 'node_modules', packageName, 'dist/semantic-events-v2.js');
    const revision2Imports = new Bun.Transpiler({ loader: 'js' }).scanImports(
      await Bun.file(revision2Leaf).text(),
    );
    if (revision2Imports.some(({ path }) => path !== 'zod' && path !== './semantic-events.js')) {
      throw new Error(
        'The installed revision 2 schema must depend only on Zod and the revision 1 schema',
      );
    }
    const revision2VerificationFile = join(consumer, 'verify-semantic-events-v2.mjs');
    await Bun.write(
      revision2VerificationFile,
      `
      import { deepStrictEqual, ok, strictEqual } from 'node:assert';
      import { readFile } from 'node:fs/promises';
      import {
        readSemanticEvent,
        selectSemanticEventRevision,
        SemanticEventV2Schema,
      } from ${JSON.stringify(revision2Specifier)};

      const packageDirectory = new URL('./node_modules/' + ${JSON.stringify(packageName)} + '/', import.meta.url);
      const readme = await readFile(new URL('README.md', packageDirectory), 'utf8');
      async function readFixture(name) {
        const path = 'src/__fixtures__/' + name + '.json';
        ok(readme.includes('](' + path + ')'), 'Missing installed README fixture link to ' + path);
        return JSON.parse(await readFile(new URL(path, packageDirectory), 'utf8'));
      }
      const events = await readFixture('semantic-events-v2');
      for (const event of events) {
        deepStrictEqual(SemanticEventV2Schema.parse(event), event);
        deepStrictEqual(readSemanticEvent(event), { ok: true, revision: 2, event });
      }
      for (const event of await readFixture('semantic-events-v1')) {
        deepStrictEqual(readSemanticEvent(event), { ok: true, revision: 1, event });
        strictEqual(SemanticEventV2Schema.safeParse(event).success, false);
      }
      const [first] = events;
      strictEqual(readSemanticEvent({ ...first, version: 3 }).code, 'unsupported-revision');
      strictEqual(SemanticEventV2Schema.safeParse({
        ...first,
        observation: { ...first.observation, content: 'excluded content' },
      }).success, false);
      strictEqual(selectSemanticEventRevision([1, 2]), 2);
      strictEqual(selectSemanticEventRevision(undefined), 1);
      console.log('Installed revision 2 semantic events verified against the packaged fixtures.');
    `,
    );
    await $`node ${revision2VerificationFile}`.cwd(consumer);
    await $`bun ${revision2VerificationFile}`.cwd(consumer);

    const workerSpecifier = packageName + '/worker-contracts';
    const workerVerificationFile = join(consumer, 'verify-worker-pairing.mjs');
    await Bun.write(
      workerVerificationFile,
      `
      import { deepStrictEqual, ok, strictEqual } from 'node:assert';
      import { readFile } from 'node:fs/promises';
      import {
        authorizeWorkerPairing,
        decideWorkerPairing,
        observeWorkerPairing,
        parseWorkerPairingCommand,
        WorkerPairingStatusSchema,
      } from ${JSON.stringify(workerSpecifier)};

      const packageDirectory = new URL('./node_modules/' + ${JSON.stringify(packageName)} + '/', import.meta.url);
      const fixturePath = 'src/__fixtures__/worker-pairing-v1.json';
      const readme = await readFile(new URL('README.md', packageDirectory), 'utf8');
      ok(readme.includes('](' + fixturePath + ')'), 'Missing installed README link to pairing fixture');
      const commands = JSON.parse(await readFile(new URL(fixturePath, packageDirectory), 'utf8'));
      for (const command of Object.values(commands)) {
        deepStrictEqual(parseWorkerPairingCommand(command), { ok: true, value: command });
      }
      const { scopeId, installationId, origin, attemptId } = commands.start;
      const owner = { kind: 'owner', scopeId, installationId, origin, attemptId, ownerId: '10000000-0000-4000-8000-000000000004' };
      const machine = { ...owner, kind: 'machine', keyId: '10000000-0000-4000-8000-000000000005' };
      const now = 1_700_000_000_000;
      const pending = decideWorkerPairing(undefined, commands.start, machine, now);
      ok(pending.ok);
      const confirmed = decideWorkerPairing(pending.record, commands.confirm, owner, now);
      ok(confirmed.ok);
      const active = decideWorkerPairing(confirmed.record, commands.claim, machine, now);
      ok(active.ok);
      strictEqual(authorizeWorkerPairing(active.record, machine, 1), true);
      strictEqual(authorizeWorkerPairing(active.record, machine, 2), false);
      strictEqual(decideWorkerPairing(active.record, commands.claim, machine, now).ok, false);
      const status = WorkerPairingStatusSchema.parse(observeWorkerPairing(active.record, machine));
      strictEqual(status.state, 'active');
      strictEqual('keyId' in status, false);
    `,
    );
    await $`node ${workerVerificationFile}`.cwd(consumer);
    await $`bun ${workerVerificationFile}`.cwd(consumer);

    const accountingSpecifier = packageName + '/accounting';
    // Every module the accounting entry reaches, directly or not.
    const accountingModules = new Set(['./accounting.js']);
    const accountingPackages = new Set<string>();
    for (const module of accountingModules) {
      const file = join(consumer, 'node_modules', packageName, 'dist', module);
      const transpiler = new Bun.Transpiler({ loader: 'js' });
      for (const { path } of transpiler.scanImports(await Bun.file(file).text())) {
        (path.startsWith('./') ? accountingModules : accountingPackages).add(path);
      }
    }
    const reached = [...accountingModules, ...accountingPackages].toSorted().join(' ');
    if (reached !== './accounting-copy.js ./accounting-schemas.js ./accounting.js zod') {
      throw new Error(`The installed accounting entry reaches: ${reached}`);
    }
    const accountingVerificationFile = join(consumer, 'verify-accounting.mjs');
    await Bun.write(
      accountingVerificationFile,
      `
      import { deepStrictEqual, ok } from 'node:assert';
      import { readFile } from 'node:fs/promises';
      import {
        accountingVectors,
        expectedAccountingSteps,
        replayAccountingVector,
      } from ${JSON.stringify(accountingSpecifier + '-testing')};

      const packageDirectory = new URL('./node_modules/' + ${JSON.stringify(packageName)} + '/', import.meta.url);
      const readme = await readFile(new URL('README.md', packageDirectory), 'utf8');
      for (const name of ['budget-transition-vectors-v1', 'accounting-extension-vectors-v1']) {
        const path = 'src/__fixtures__/' + name + '.json';
        ok(readme.includes('](' + path + ')'), 'Missing installed README fixture link to ' + path);
        const document = JSON.parse(await readFile(new URL(path, packageDirectory), 'utf8'));
        // The hosted ledger's notes stay in the repository: the package ships the transitions only.
        deepStrictEqual(Object.keys(document), ['version', 'vectors']);
        const { vectors } = document;
        ok(vectors.every((vector) => !Object.hasOwn(vector, 'hosted')), path + ' carries hosted notes');
        const exported = accountingVectors.filter((vector) => vector.source === name);
        deepStrictEqual(exported.map(({ id }) => id), vectors.map(({ id }) => id));
      }
      for (const vector of accountingVectors) {
        deepStrictEqual(replayAccountingVector(vector), expectedAccountingSteps(vector), vector.id);
      }
      console.log('Installed accounting entries replayed every packaged vector.');
    `,
    );
    await $`node ${accountingVerificationFile}`.cwd(consumer);
    await $`bun ${accountingVerificationFile}`.cwd(consumer);

    for (const browserSpecifier of [
      packageName,
      packageName + '/client',
      semanticSpecifier,
      revision2Specifier,
      workerSpecifier,
      accountingSpecifier,
      accountingSpecifier + '-testing',
    ]) {
      const browserEntry = join(consumer, 'browser.js');
      await Bun.write(browserEntry, `export * from ${JSON.stringify(browserSpecifier)};`);
      const browser = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
      if (!browser.success || browser.logs.length > 0) {
        throw new Error(browser.logs.map((log) => log.message).join('\n'));
      }
    }
    // COR-3230: the released reader of revision 1 and this package, reading each other's events.
    await verifyInstalledBackchannel(consumer);
  } else if (library === 'backchannel-svelte') {
    // Svelte components load only through a Svelte-aware bundler, so Node cannot import this
    // package by itself. The consumer bundles it as an application would, renders the provider on
    // the server, and runs that bundle on Node and Bun.
    await Bun.write(
      join(consumer, 'host.svelte'),
      `<script lang="ts">
  import Provider from '@lostgradient/backchannel-svelte/provider';
  let { cache, transport }: { cache: never; transport: never } = $props();
</script>

<Provider scope="release-smoke" {cache} {transport}>
  <p>installed provider</p>
</Provider>
`,
    );
    const serverEntry = join(consumer, 'server-entry.ts');
    await Bun.write(
      serverEntry,
      `
      import { QueryClient } from '@tanstack/svelte-query';
      import { render } from 'svelte/server';
      import { createCatalogHost, createPagination } from '@lostgradient/backchannel-svelte';
      import Host from './host.svelte';

      const { body } = render(Host, { props: { cache: new QueryClient(), transport: {} } });
      if (!body.includes('installed provider')) throw new Error('The provider did not render its children');
      if (typeof createCatalogHost !== 'function' || typeof createPagination !== 'function') {
        throw new Error('The installed bindings are missing their exports');
      }
      console.log('rendered');
    `,
    );
    const server = await Bun.build({
      entrypoints: [serverEntry],
      target: 'node',
      outdir: join(consumer, 'server-output'),
      plugins: [sveltePlugin({ generate: 'server', development: false })],
    });
    if (!server.success || server.logs.length > 0) {
      throw new Error(server.logs.map((log) => log.message).join('\n'));
    }
    const bundle = server.outputs[0]?.path;
    if (bundle === undefined) throw new Error('The server bundle was not written');
    await $`node ${bundle}`.cwd(consumer);
    await $`bun ${bundle}`.cwd(consumer);
    // Bun loads the Svelte sources itself: the post-publication smoke test imports the root with it.
    await $`bun --eval ${`const bindings = await import('@lostgradient/backchannel-svelte'); if (typeof bindings.createCatalogHost !== 'function') throw new Error('No bindings');`}`.cwd(
      consumer,
    );
    const browserEntry = join(consumer, 'browser.ts');
    await Bun.write(
      browserEntry,
      `export * from '@lostgradient/backchannel-svelte';
       export { default as Provider } from '@lostgradient/backchannel-svelte/provider';`,
    );
    const browser = await Bun.build({
      entrypoints: [browserEntry],
      target: 'browser',
      plugins: [sveltePlugin({ generate: 'client', development: false })],
    });
    if (!browser.success || browser.logs.length > 0) {
      throw new Error(browser.logs.map((log) => log.message).join('\n'));
    }
    await assertSingleStorage(consumer, ['credentials']);
  } else if (library === 'backchannel-mcp') {
    // The installed mount serves a catalog's operation as an MCP tool to the official client.
    const clientVersion = catalog['@modelcontextprotocol/client'];
    await $`npm install --ignore-scripts --no-audit --no-fund ${'@modelcontextprotocol/client@' + clientVersion}`.cwd(
      consumer,
    );
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { deepStrictEqual, ok, strictEqual } from 'node:assert';
      import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
      import { createOperationHandler, defineOperation } from '@lostgradient/backchannel';
      import { createOperationMcpMount } from '@lostgradient/backchannel-mcp';
      import { z } from 'zod';

      for (const specifier of ${JSON.stringify(specifiers)}) {
        ok(Object.keys(await import(specifier)).length > 0, specifier + ' exports nothing');
      }
      const echo = defineOperation({
        name: 'probe.echo',
        mcpExposable: true,
        summary: 'Echo a message',
        destructive: false,
        inputSchema: z.object({ message: z.string() }),
        outputSchema: z.object({ message: z.string() }),
        access: { kind: 'public' },
        transports: { http: true, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
        unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
        invoke: async ({ input }) => ({ message: input.message }),
      });
      const handler = createOperationHandler({
        operations: [echo],
        host: {},
        mounts: [createOperationMcpMount({ serverInfo: { name: 'release-smoke', version: '1.0.0' } })],
      });
      const client = new Client({ name: 'release-smoke-client', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL('http://catalog.test/mcp'), {
          fetch: (url, init) => handler(new Request(url, init)),
        }),
      );
      try {
        const { tools } = await client.listTools();
        deepStrictEqual(tools.map((tool) => tool.name), ['probe.echo']);
        const result = await client.callTool({ name: 'probe.echo', arguments: { message: 'hello' } });
        deepStrictEqual(result.structuredContent, { message: 'hello' });
        strictEqual(result.isError ?? false, false);
      } finally {
        await client.close();
      }
    `,
    );
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
    await assertSingleStorage(consumer, ['credentials', 'mcp']);
  } else if (library === 'velveteen') {
    // A project that installs only the tarball compiles one Svelte page through the compiler entry,
    // then builds a one-route production application: the build reads Velveteen's own client
    // sources by path, which only an installed copy proves present.
    await Bun.write(
      join(consumer, 'src/Page.svelte'),
      `<script lang="ts">
  import { counter } from './counter.svelte.ts';
  const state = counter();
</script>

<button onclick={() => state.increment()}>Count: {state.value}</button>
<style>
  button { color: rgb(1, 2, 3); }
</style>
`,
    );
    await Bun.write(
      join(consumer, 'src/counter.svelte.ts'),
      'export function counter() { let value = $state(3); return { get value() { return value; }, increment() { value += 1; } }; }',
    );
    await Bun.write(
      join(consumer, 'src/server.ts'),
      "import { render } from 'svelte/server'; import Page from './Page.svelte'; export const rendered = render(Page);",
    );
    await Bun.write(
      join(consumer, 'src/client.ts'),
      "import { mount } from 'svelte'; import Page from './Page.svelte'; mount(Page, { target: document.body });",
    );
    await Bun.write(
      join(consumer, 'routes/+page.svelte'),
      '<h1>Installed Velveteen</h1>\n<p>It builds from the tarball.</p>\n',
    );
    await Bun.write(join(consumer, 'static/robots.txt'), 'User-agent: *\n');
    const verificationFile = join(consumer, 'verify.ts');
    await Bun.write(
      verificationFile,
      `
      import { strictEqual } from 'node:assert';
      import { join } from 'node:path';
      import { buildProduction } from '@lostgradient/velveteen/build';
      import { buildInlinePage } from '@lostgradient/velveteen/build/inline-page';
      import { createSveltePlugin } from '@lostgradient/velveteen/compiler';
      import { createApplication } from '@lostgradient/velveteen/server';

      for (const specifier of ${JSON.stringify(specifiers)}) {
        if (specifier.endsWith('/create')) continue;
        await import(specifier);
      }
      const root = import.meta.dir;
      const client = await Bun.build({
        entrypoints: [join(root, 'src/client.ts')],
        outdir: join(root, 'client'),
        target: 'browser',
        plugins: [createSveltePlugin({ css: 'external', hmr: false })],
      });
      if (!client.success) throw new Error(JSON.stringify(client.logs));
      if (!client.outputs.some((output) => output.path.endsWith('.css'))) {
        throw new Error('The compiled page emitted no stylesheet');
      }
      const server = await Bun.build({
        entrypoints: [join(root, 'src/server.ts')],
        outdir: join(root, 'server'),
        target: 'bun',
        plugins: [createSveltePlugin({ target: 'server', css: 'external', hmr: false })],
      });
      if (!server.success) throw new Error(JSON.stringify(server.logs));
      const entry = server.outputs.find((output) => output.kind === 'entry-point');
      if (!entry) throw new Error('The server entry was not emitted');
      const { rendered } = await import(entry.path);
      strictEqual(rendered.body.includes('Count: 3'), true);
      const inline = await buildInlinePage({
        entry: join(root, 'src/client.ts'),
        title: 'Installed page',
        plugins: [createSveltePlugin({ css: 'external', hmr: false })],
      });
      strictEqual(inline.html.includes('Count: '), true);
      strictEqual(/<link\\b|<script[^>]*\\ssrc=/.test(inline.html), false);

      const generation = await buildProduction({
        projectDirectory: root,
        routesDirectory: join(root, 'routes'),
        staticDirectory: join(root, 'static'),
        outputDirectory: join(root, 'output'),
      });
      for (const file of ['velveteen-manifest.js', 'velveteen-registry.js']) {
        if (!(await Bun.file(join(generation.directory, file)).exists())) {
          throw new Error(file + ' was not written');
        }
      }
      const { manifest } = await import(join(generation.directory, 'velveteen-manifest.js'));
      const { registry } = await import(join(generation.directory, 'velveteen-registry.js'));
      const application = await createApplication({ publicOrigin: 'https://example.test', generation: { directory: generation.directory, manifest }, registry });
      const response = await application.fetch(new Request('https://example.test/'));
      strictEqual(response.status, 200);
      strictEqual((await response.text()).includes('Installed Velveteen'), true);
    `,
    );
    await $`bun ${verificationFile}`.cwd(consumer);
  } else if (library === 'api-key-settings' || library === 'connected-apps') {
    // The tarball names the published Cinder release as the floor of its optional peer, so the
    // consumer installs that release, as a host that mounts the page does.
    const cinderVersion = rootScriptEnvironment()['CINDER_VERSION'];
    if (!cinderVersion) {
      throw new Error('Set CINDER_VERSION to the cinder-version the tarball was packed with');
    }
    const installed: { peerDependencies: Record<string, string> } = await Bun.file(
      join(consumer, 'node_modules', packageName, 'package.json'),
    ).json();
    const expectedCinder = openReleaseRange(cinderVersion);
    if (installed.peerDependencies['@lostgradient/cinder'] !== expectedCinder) {
      throw new Error(
        `The Cinder peer is ${installed.peerDependencies['@lostgradient/cinder']}, not ${expectedCinder}`,
      );
    }
    await $`npm install --ignore-scripts --no-audit --no-fund ${'@lostgradient/cinder@' + cinderVersion}`.cwd(
      consumer,
    );
    // The operations entry imports on Node and Bun; the Svelte entries load only through a
    // Svelte-aware bundler, so the consumer bundles them as an application would.
    const nodeVerification = join(consumer, 'verify.mjs');
    await Bun.write(
      nodeVerification,
      `
      import { strictEqual } from 'node:assert';
      const operations = await import(${JSON.stringify(packageName + '/backchannel')});
      strictEqual(Object.keys(operations).length > 0, true);
    `,
    );
    await $`node ${nodeVerification}`.cwd(consumer);
    await $`bun ${nodeVerification}`.cwd(consumer);
    const hookPrefix = library === 'api-key-settings' ? 'ApiKeySettings' : 'ConnectedApps';
    const serverEntry = join(consumer, 'server-entry.ts');
    await Bun.write(
      serverEntry,
      `
      import Page from ${JSON.stringify(packageName + '/ui')};
      import * as bindings from ${JSON.stringify(packageName + '/svelte')};

      if (typeof Page !== 'function') throw new Error('The page is not a component');
      if (typeof bindings.${hookPrefix}Provider !== 'function') throw new Error('No provider');
      if (typeof bindings.get${hookPrefix}Host !== 'function') throw new Error('No host lookup');
      console.log('imported');
    `,
    );
    for (const [generate, target] of [
      ['server', 'node'],
      ['client', 'browser'],
    ] as const) {
      const bundle = await Bun.build({
        entrypoints: [serverEntry],
        target,
        outdir: join(consumer, generate + '-output'),
        plugins: [sveltePlugin({ generate, development: false })],
      });
      if (!bundle.success || bundle.logs.length > 0) {
        throw new Error(bundle.logs.map((log) => log.message).join('\n'));
      }
      if (generate === 'server') {
        const path = bundle.outputs[0]?.path;
        if (path === undefined) throw new Error('The server bundle was not written');
        await $`bun ${path}`.cwd(consumer);
      }
    }
    await assertSingleStorage(consumer, ['credentials']);
  } else if (library === 'mcp') {
    // Case one: a consumer that installs only the issuer. Its optional peers stay out, and the
    // entries a Worker uses import and run without them.
    for (const absent of ['pg', '@lostgradient/storage-postgres']) {
      if (await Bun.file(join(consumer, 'node_modules', absent, 'package.json')).exists()) {
        throw new Error(
          `${absent} was installed for a consumer that never imports ./oauth/postgres`,
        );
      }
    }
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { strictEqual } from 'node:assert';
      import { MemoryStorage } from '@lostgradient/storage';
      import { createProtectedHttpHandler, createRequestAdmission, createMemoryAdmissionStore, createRedisAdmissionStore } from '@lostgradient/mcp/http';
      import { OAuthStore, externalOAuth, hostedOAuth, createOAuthAdmission } from '@lostgradient/mcp/oauth';

      strictEqual(typeof hostedOAuth, 'function');
      const admissionStore = createMemoryAdmissionStore();
      const limits = { maximumRequests: 1, windowMilliseconds: 60_000 };
      const admission = createRequestAdmission({
        store: admissionStore, namespace: 'installed', onStoreFailure: () => { throw new Error('Unexpected admission failure'); },
        network: { maximumRequests: 10, windowMilliseconds: 60_000 }, request: limits,
        failedAuthentication: limits, maximumConcurrent: 1, leaseMilliseconds: 60_000,
        clientKey: () => 'trusted-peer',
      });
      strictEqual(typeof createRedisAdmissionStore, 'function');
      const protectedHandler = createProtectedHttpHandler({
        origin: 'https://equipment.example.com', resourcePath: '/bounded', issuer: 'https://equipment.example.com', scopes: [], admission,
        verifyAccessToken: async () => ({ issuer: 'https://equipment.example.com', audience: 'https://equipment.example.com/bounded', subject: 'owner', scopes: [], expiresAt: Date.now()+60_000 }),
        resolvePrincipal: async () => ({ delegableScopes: [] }), dispatch: () => new Response('ok'),
      });
      const bounded = () => new Request('https://equipment.example.com/bounded', { headers: { authorization: 'Bearer valid' } });
      strictEqual(await (await protectedHandler(bounded())).text(), 'ok');
      strictEqual((await protectedHandler(bounded())).status, 429);
      const oauthAdmission = createOAuthAdmission({
        store: admissionStore, namespace: 'installed', onStoreFailure: () => { throw new Error('Unexpected OAuth admission failure'); }, clientKey: () => 'trusted-peer',
        categories: { authorize: limits, register: limits, tokenNetwork: limits, tokenClient: limits, revoke: limits },
      });
      strictEqual(await oauthAdmission.check('register', bounded()), null);
      strictEqual((await oauthAdmission.check('register', bounded())).status, 429);

      const store = new OAuthStore(new MemoryStorage());
      strictEqual(store instanceof OAuthStore, true);
      strictEqual((await store.purgeExpired({ maximumEntries: 1 })).scanned, 0);
      await store.createConsent('expired-cleanup-probe', {
        issuer: 'https://equipment.example.com', client: 'probe-client', redirect: 'https://client.example.com/callback',
        csrf: 'probe-csrf', binding: 'probe-binding', subject: 'probe-owner', challenge: 'a'.repeat(43),
        expiresAt: Date.now()-1, tenant: 'probe-tenant', resource: 'https://equipment.example.com/bounded', scopes: [], state: '',
      });
      const purged = await store.purgeExpired({ maximumEntries: 1 });
      strictEqual(purged.scanned, 1);
      strictEqual(purged.deleted, 1);
      strictEqual(typeof purged.cursor, 'string');
      strictEqual((await store.purgeExpired({ maximumEntries: 1, cursor: purged.cursor })).scanned, 0);

      const authority = { issuer: 'https://login.example.com', verifyAccessToken: async () => null, resolvePrincipal: async () => null };
      strictEqual(externalOAuth(authority), authority);
      const handler = createProtectedHttpHandler({
        origin: 'https://equipment.example.com',
        resourcePath: '/api/mcp',
        issuer: authority.issuer,
        scopes: [],
        verifyAccessToken: authority.verifyAccessToken,
        resolvePrincipal: authority.resolvePrincipal,
        dispatch: () => new Response(),
      });
      const request = (origin) => new Request('https://equipment.example.com/api/mcp', { headers: { origin } });
      strictEqual((await handler(request('https://equipment.example.com'))).status, 401);
      strictEqual((await handler(request('https://other.example.com'))).status, 403);
    `,
    );
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
    await assertSingleStorage(consumer, ['mcp']);

    // Case two: a consumer that installs the optional peers and imports ./oauth/postgres.
    const installed: {
      peerDependencies: Record<string, string>;
      exports: Record<string, unknown>;
    } = await Bun.file(join(consumer, 'node_modules/@lostgradient/mcp/package.json')).json();
    // The peer starts at the Storage Postgres release the workflow was given, which the consumer
    // installs.
    const storagePostgresVersion = rootScriptEnvironment()['STORAGE_POSTGRES_VERSION'];
    if (!storagePostgresVersion) {
      throw new Error(
        'Set STORAGE_POSTGRES_VERSION to the storage-postgres-version the tarball was packed with',
      );
    }
    const expectedStoragePostgres = openReleaseRange(storagePostgresVersion);
    if (installed.peerDependencies['@lostgradient/storage-postgres'] !== expectedStoragePostgres) {
      throw new Error(
        `The storage-postgres peer is ${installed.peerDependencies['@lostgradient/storage-postgres']}, not ${expectedStoragePostgres}`,
      );
    }
    const peerConsumer = await mkdtemp(join(tmpdir(), 'corvidae-agent-library-peer-consumer-'));
    try {
      await Bun.write(join(peerConsumer, 'package.json'), '{"private":true,"type":"module"}');
      const peers = ['@lostgradient/storage-postgres', 'pg'].map(
        (name) =>
          name +
          '@' +
          (name === '@lostgradient/storage-postgres'
            ? storagePostgresVersion
            : (installed.peerDependencies[name] ?? '')),
      );
      await $`npm install --ignore-scripts --no-audit --no-fund ${[...tarballs, ...peers]}`.cwd(
        peerConsumer,
      );
      const peerVerification = join(peerConsumer, 'verify.mjs');
      await Bun.write(
        peerVerification,
        `
        import { strictEqual } from 'node:assert';
        import { createPostgresGrantRevocationChannel, createPostgresOAuthStores } from '@lostgradient/mcp/oauth/postgres';

        strictEqual(typeof createPostgresOAuthStores, 'function');
        strictEqual(typeof createPostgresGrantRevocationChannel, 'function');
      `,
      );
      await $`node ${peerVerification}`.cwd(peerConsumer);
      await $`bun ${peerVerification}`.cwd(peerConsumer);
      await assertSingleStorage(peerConsumer, ['mcp', 'storage-postgres']);
    } finally {
      await rm(peerConsumer, { recursive: true, force: true });
    }
    await reportRemovedEntryPoints(consumer, packageName, installed.exports);
  } else if (library === 'operative-anthropic') {
    await verifyInstalledAnthropic(consumer);
  } else if (library === 'operative-gemini') {
    await verifyInstalledGemini(consumer);
  } else if (library === 'operative-codex') {
    await assertSingleInstalledCopy(consumer, '@lostgradient/codex-app-server');
    await verifyInstalledCodex(consumer);
  } else if (library === 'worker-host') {
    await verifyInstalledWorkerHost(consumer);
  } else if (library === 'operative') {
    await verifyInstalledOperative(consumer, specifiers);
  } else if (library === 'chatgpt-sign-in') {
    // The installed manifest names exactly the three entries and needs nothing installed beside it.
    const installed = join(consumer, 'node_modules', packageName);
    const manifest = (await Bun.file(join(installed, 'package.json')).json()) as Record<
      string,
      unknown
    >;
    const repository = manifest['repository'] as { directory?: string } | undefined;
    const engines = manifest['engines'] as { node?: string } | undefined;
    if (
      typeof manifest['description'] !== 'string' ||
      manifest['description'] === '' ||
      manifest['license'] !== 'MIT' ||
      repository?.directory !== 'packages/chatgpt-sign-in' ||
      engines?.node !== '>=22' ||
      'private' in manifest ||
      JSON.stringify(Object.keys(manifest['exports'] as object)) !==
        JSON.stringify(['.', './loopback-listener', './testing']) ||
      Object.keys(Object(manifest['dependencies'])).length > 0 ||
      Object.keys(Object(manifest['peerDependencies'])).length > 0
    ) {
      throw new Error('The installed sign-in manifest is not the one the release promises');
    }
    const shipped = await Array.fromAsync(new Bun.Glob('**/*').scan({ cwd: installed }));
    const stray = shipped.filter(
      (file) =>
        /\.(test|test-support|workerd-suite)\./u.test(file) || file.startsWith('dist/internal/'),
    );
    if (stray.length > 0)
      throw new Error(`The sign-in package ships test files: ${stray.join(', ')}`);

    // Each entry loads in its own module, under Node and then Bun: the root and `./testing` build a
    // sign-in whose `fetch` is never called, and the listener starts and closes.
    const entries = {
      root: `
        import { ok, strictEqual } from 'node:assert';
        import { ChatgptSignInError, createChatgptSignIn, hostRecordKey } from '@lostgradient/chatgpt-sign-in';
        strictEqual(typeof createChatgptSignIn, 'function');
        strictEqual(typeof hostRecordKey, 'string');
        ok(new ChatgptSignInError('store_failed', 'release smoke') instanceof Error);
      `,
      testing: `
        import { strictEqual } from 'node:assert';
        import { createChatgptSignIn } from '@lostgradient/chatgpt-sign-in';
        import { createMemoryCredentialStore } from '@lostgradient/chatgpt-sign-in/testing';
        const signIn = createChatgptSignIn({
          store: createMemoryCredentialStore(),
          applicationName: 'release smoke',
          fetch: () => {
            throw new Error('construction called fetch');
          },
        });
        strictEqual(typeof signIn.begin, 'function');
        strictEqual(await signIn.getSession('unknown'), undefined);
      `,
      listener: `
        import { ok } from 'node:assert';
        import { startLoopbackListener } from '@lostgradient/chatgpt-sign-in/loopback-listener';
        const listener = await startLoopbackListener();
        ok(listener.port > 0);
        await listener.close();
        await listener.close();
      `,
    };
    for (const [name, source] of Object.entries(entries)) {
      const file = join(consumer, `verify-${name}.mjs`);
      await Bun.write(file, source);
      await $`node ${file}`.cwd(consumer);
      await $`bun ${file}`.cwd(consumer);
    }

    // The root and `./testing` load apart from the listener: a browser build has no `node:http`,
    // and a Worker running under workerd imports both.
    const browserEntry = join(consumer, 'browser.js');
    await Bun.write(
      browserEntry,
      `export * from '@lostgradient/chatgpt-sign-in'; export * from '@lostgradient/chatgpt-sign-in/testing';`,
    );
    const browser = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
    if (!browser.success || browser.logs.length > 0) {
      throw new Error(browser.logs.map((log) => log.message).join('\n'));
    }
    for (const output of browser.outputs) {
      const text = await output.text();
      if (text.includes('node:http')) {
        throw new Error('The sign-in root or testing entry pulls in node:http');
      }
    }
    await Bun.write(
      join(consumer, 'worker.ts'),
      `
      import { createChatgptSignIn } from '@lostgradient/chatgpt-sign-in';
      import { createMemoryCredentialStore } from '@lostgradient/chatgpt-sign-in/testing';
      export default {
        fetch: () =>
          Response.json({
            signIn: typeof createChatgptSignIn,
            store: typeof createMemoryCredentialStore,
          }),
      };
    `,
    );
    // Miniflare resolves the Worker's module path against the working directory, and the verifier
    // runs from the repository while this consumer sits outside it. The temporary directory is a
    // symbolic link on macOS, so the Worker's path is the real one the working directory reports.
    const workingDirectory = process.cwd();
    const realConsumer = await realpath(consumer);
    process.chdir(realConsumer);
    try {
      const answer = await withWorker(
        { entry: join(realConsumer, 'worker.ts') },
        async ({ dispatchFetch }) => {
          const response = await dispatchFetch('https://example.test/');
          return response.json();
        },
      );
      if (JSON.stringify(answer) !== JSON.stringify({ signIn: 'function', store: 'function' })) {
        throw new Error(`The Worker did not load the sign-in entries: ${JSON.stringify(answer)}`);
      }
    } finally {
      process.chdir(workingDirectory);
    }
  } else if (library === 'codex-app-server') {
    // The installed manifest exposes the root entry and the two managed-server dependencies.
    const installed = join(consumer, 'node_modules', packageName);
    const manifest = (await Bun.file(join(installed, 'package.json')).json()) as Record<
      string,
      unknown
    >;
    const repository = manifest['repository'] as { directory?: string } | undefined;
    const engines = manifest['engines'] as { node?: string; bun?: string } | undefined;
    if (
      typeof manifest['description'] !== 'string' ||
      manifest['description'] === '' ||
      manifest['license'] !== 'MIT' ||
      repository?.directory !== 'packages/codex-app-server' ||
      engines?.node !== '>=22' ||
      engines.bun !== '>=1.4.0' ||
      'private' in manifest ||
      JSON.stringify(Object.keys(manifest['exports'] as object)) !== JSON.stringify(['.']) ||
      !isDeepStrictEqual(manifest['dependencies'], {
        'smol-toml': catalog['smol-toml'],
        ws: catalog.ws,
      }) ||
      Object.keys(Object(manifest['peerDependencies'])).length > 0
    ) {
      throw new Error(
        'The installed Codex App Server manifest is not the one the release promises',
      );
    }
    const shipped = await Array.fromAsync(new Bun.Glob('**/*').scan({ cwd: installed }));
    const stray = shipped.filter(
      (file) =>
        /\.(test|test-support)\./u.test(file) ||
        file.startsWith('dist/internal/') ||
        file.startsWith('scripts/'),
    );
    if (stray.length > 0) {
      throw new Error(
        `The Codex App Server package ships files it should not: ${stray.join(', ')}`,
      );
    }
    for (const declaration of [
      'dist/protocol/ServerNotification.d.ts',
      'dist/protocol/v2/Thread.d.ts',
    ]) {
      if (!shipped.includes(declaration)) {
        throw new Error(`The Codex App Server package does not ship ${declaration}`);
      }
    }

    // A stand-in for `codex app-server`, written into the consumer: it answers `initialize` with a
    // `userAgent` naming the pinned release and `account/read` as Codex does for an environment
    // credential, and ends when its input closes.
    await Bun.write(
      join(consumer, 'fake-app-server.mjs'),
      `
      import { createInterface } from 'node:readline';
      const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
      createInterface({ input: process.stdin }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.method === 'initialize') {
          send({
            id: message.id,
            result: {
              userAgent: message.params.clientInfo.name + '/0.174.0 (Fake OS 1.0; arm64) fake (fake; 0)',
              codexHome: '/fake/codex-home',
              platformFamily: 'unix',
              platformOs: 'macos',
            },
          });
        } else if (message.method === 'account/read') {
          send({ id: message.id, result: { account: null, requiresOpenaiAuth: false } });
        }
      });
    `,
    );
    // The client starts the fake through the running runtime's own executable, under Node and then
    // Bun, and reports a missing executable as its own error.
    const clientScenario = `
      import { deepStrictEqual, rejects, strictEqual } from 'node:assert';
      import { join } from 'node:path';
      import {
        CodexAppServerClient,
        CodexBinaryNotFoundError,
        CodexHostUnavailableError,
        PINNED_CODEX_VERSION,
        createCodexActiveTurns,
        createCodexHostLifecycle,
        createCodexModelCatalog,
        locateCodexExecutable,
        readCodexRateLimits,
        requirePinnedCodex,
      } from '@lostgradient/codex-app-server';

      strictEqual(PINNED_CODEX_VERSION, '0.174.0');
      // The host helpers load from the installed package alone and refuse a missing binary
      // without running anything.
      const located = await locateCodexExecutable({
        candidates: [join(import.meta.dirname, 'no-such-codex')],
      });
      deepStrictEqual(located, { status: 'missing' });
      await rejects(async () => requirePinnedCodex(located), CodexHostUnavailableError);
      deepStrictEqual(
        [createCodexActiveTurns, createCodexHostLifecycle, createCodexModelCatalog, readCodexRateLimits].map(
          (helper) => typeof helper,
        ),
        ['function', 'function', 'function', 'function'],
      );
      await rejects(
        CodexAppServerClient.start({ executable: join(import.meta.dirname, 'no-such-codex') }),
        CodexBinaryNotFoundError,
      );
      const client = await CodexAppServerClient.start({
        executable: process.execPath,
        prefixArguments: [join(import.meta.dirname, 'fake-app-server.mjs')],
      });
      try {
        strictEqual(client.server.version, '0.174.0');
        deepStrictEqual(await client.readAccount(), { account: null, requiresOpenaiAuth: false });
      } finally {
        await client.close();
      }
    `;
    const scenarioFile = join(consumer, 'verify-client.mjs');
    await Bun.write(scenarioFile, clientScenario);
    await $`node ${scenarioFile}`.cwd(consumer);
    await $`bun ${scenarioFile}`.cwd(consumer);

    // A TypeScript consumer type-checks against the shipped declarations with nothing skipped:
    // `@types/node` comes from the consumer, at the versions the repository uses.
    await $`npm install --ignore-scripts --no-audit --no-fund ${`typescript@${catalog.typescript}`} ${`@types/node@${catalog['@types/node']}`}`.cwd(
      consumer,
    );
    await Bun.write(
      join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2022',
          types: ['node'],
        },
        include: ['typed-consumer.ts'],
      }),
    );
    await Bun.write(
      join(consumer, 'typed-consumer.ts'),
      `
      import { CodexAppServerClient } from '@lostgradient/codex-app-server';
      import type {
        CodexAppServerOptions,
        GetAccountResponse,
        ServerNotification,
        Thread,
        ThreadItem,
        Turn,
      } from '@lostgradient/codex-app-server';

      const options: CodexAppServerOptions = { executable: 'codex' };
      export async function account(): Promise<GetAccountResponse> {
        const client = await CodexAppServerClient.start(options);
        return client.readAccount();
      }
      export function describe(notification: ServerNotification, thread: Thread, item: ThreadItem, turn: Turn): string {
        return [notification.method, thread.id, item.type, turn.status].join(' ');
      }
    `,
    );
    await $`node ${join(consumer, 'node_modules/typescript/bin/tsc')} -p tsconfig.json`.cwd(
      consumer,
    );
  } else if (library === 'web-push') {
    // The installed command prints a key pair, and the installed sender signs and encrypts with it,
    // on Node and on Bun, without the network.
    const keys = await $`${join(consumer, 'node_modules/.bin/generate-vapid-keys')}`.text();
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { strictEqual } from 'node:assert';
      import { createECDH, randomBytes } from 'node:crypto';
      import { sendWebPush } from '@lostgradient/web-push';

      // The keys arrive on standard input, so no file holds the private one.
      let input = '';
      for await (const chunk of process.stdin) input += chunk;
      let length = 0;
      const result = await sendWebPush(
        {
          endpoint: 'https://push.example.net/release-smoke',
          keys: {
            p256dh: createECDH('prime256v1').generateKeys('base64url'),
            auth: randomBytes(16).toString('base64url'),
          },
        },
        'release smoke',
        {
          vapid: { ...JSON.parse(input), subject: 'mailto:release@example.com' },
          fetch: async (url, init) => {
            length = init.body.length;
            return new Response(null, { status: 201 });
          },
        },
      );
      strictEqual(result.outcome, 'delivered');
      strictEqual(length, 86 + 'release smoke'.length + 17);
    `,
    );
    await $`node ${verificationFile} < ${Buffer.from(keys)}`.cwd(consumer);
    await $`bun ${verificationFile} < ${Buffer.from(keys)}`.cwd(consumer);
    // The sender runs on Web Crypto alone, so the root entry bundles for a Worker.
    const browserEntry = join(consumer, 'browser.js');
    await Bun.write(browserEntry, `export * from ${JSON.stringify(packageName)};`);
    const browser = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
    if (!browser.success || browser.logs.length > 0) {
      throw new Error(browser.logs.map((log) => log.message).join('\n'));
    }
  } else if (library === 'billing') {
    // The installed command loads a catalog and refuses to run without a key, on Node and on Bun,
    // and the installed stand-in answers the installed SDK.
    const source = `
      import { defineCatalog, monthly } from '@lostgradient/billing/catalog';
      export default defineCatalog({
        application: 'smoke',
        currency: 'usd',
        features: [],
        products: {
          pro: { name: 'Pro', taxCode: 'txcd_10103001', features: [], prices: { monthly: monthly(1) } },
        },
      });
    `;
    await Bun.write(join(consumer, 'catalog.mjs'), source);
    await Bun.write(join(consumer, 'catalog.ts'), source);
    const command = join(consumer, 'node_modules/.bin/billing');
    for (const [runtime, file] of [
      ['node', 'catalog.mjs'],
      ['bun', 'catalog.ts'],
    ] as const) {
      const refused = await $`${runtime} ${command} push --catalog ${file}`
        .cwd(consumer)
        .env({ ...rootScriptEnvironment(), STRIPE_SECRET_KEY: '' })
        .quiet()
        .nothrow();
      if (
        refused.exitCode !== 1 ||
        !refused.stderr.toString().includes('STRIPE_SECRET_KEY is not set')
      ) {
        throw new Error(`billing on ${runtime}: ${refused.stderr.toString()}`);
      }
    }
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { strictEqual } from 'node:assert';
      import { Stripe } from 'stripe';
      import { createStripeStandIn } from '@lostgradient/billing/testing';

      for (const specifier of ${JSON.stringify(specifiers)}) {
        await import(specifier);
      }
      const stripe = new Stripe('sk_test_release_smoke', {
        httpClient: Stripe.createFetchHttpClient(createStripeStandIn().fetch),
      });
      const product = await stripe.products.create({ name: 'Pro' });
      strictEqual((await stripe.products.retrieve(product.id)).name, 'Pro');
    `,
    );
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
    // A pricing page imports the catalog entry alone, so it bundles without the SDK.
    const browserEntry = join(consumer, 'browser.js');
    await Bun.write(browserEntry, `export * from '@lostgradient/billing/catalog';`);
    const browser = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
    const bundled = browser.success ? await browser.outputs[0]!.text() : undefined;
    if (bundled === undefined || bundled.includes('api.stripe.com')) {
      throw new Error('The catalog entry does not bundle for a browser without the SDK');
    }
  } else if (library === 'cryptography') {
    // The installed package seals a value and opens it under the exported, re-imported key, and its
    // synchronous hash finds `node:crypto`, on Node and on Bun.
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(
      verificationFile,
      `
      import { strictEqual } from 'node:assert';
      import {
        decrypt,
        encrypt,
        exportEncryptionKey,
        generateEncryptionKey,
        importEncryptionKey,
        sha256Hex,
        sha256HexSync,
      } from '@lostgradient/cryptography';

      for (const specifier of ${JSON.stringify(specifiers)}) {
        await import(specifier);
      }
      const key = await generateEncryptionKey();
      const restored = await importEncryptionKey(await exportEncryptionKey(key));
      strictEqual(restored.keyId, key.keyId);
      const stored = await encrypt('release smoke', key);
      strictEqual(await decrypt(stored, { current: restored }), 'release smoke');
      strictEqual(sha256HexSync('release smoke'), await sha256Hex('release smoke'));
    `,
    );
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
    // Encryption runs on Web Crypto alone, so the root entry bundles for a browser.
    const browserEntry = join(consumer, 'browser.js');
    await Bun.write(browserEntry, `export * from ${JSON.stringify(packageName)};`);
    const browser = await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
    if (!browser.success || browser.logs.length > 0) {
      throw new Error(browser.logs.map((log) => log.message).join('\n'));
    }
  } else {
    const tests = [
      ...specifiers.map((specifier) => `await import(${JSON.stringify(specifier)});`),
      library === 'armorer'
        ? `import { createTool as root } from 'armorer';
         import { createTool as lazy } from 'armorer/lazy';
         if (root !== lazy) throw new Error('Armorer entry points created distinct tool factories');`
        : library === 'conversationalist'
          ? `import { materializeToolResult as owner } from 'armorer/protocol';
         import { materializeToolResult as shared } from 'conversationalist/conversation';
         if (owner !== shared) throw new Error('Conversationalist duplicated the Armorer protocol');`
          : library === 'operative-openrouter' || library === 'operative-openai'
            ? // The output-limit control (COR-3028); the other scenarios run as modules below.
              outputLimitControl(outputLimitProviders[library])
            : // Storage identity is shared: the dependents resolve the one installed Storage.
              `import { MemoryStorage } from '@lostgradient/storage';
         if (typeof MemoryStorage !== 'function') throw new Error('Storage did not export MemoryStorage');`,
    ];
    if (
      library !== 'armorer' &&
      library !== 'conversationalist' &&
      library !== 'operative-openai' &&
      library !== 'operative-openrouter'
    ) {
      await assertSingleStorage(consumer, [
        'storage',
        'storage-cloudflare',
        'storage-d1',
        'storage-postgres',
        'credentials',
      ]);
    }
    const verificationFile = join(consumer, 'verify.mjs');
    await Bun.write(verificationFile, tests.join('\n'));
    await $`node ${verificationFile}`.cwd(consumer);
    await $`bun ${verificationFile}`.cwd(consumer);
    if (library === 'credentials') await verifyInstalledCredentials(consumer, tarballs);
    // The provider scenarios run after the entry-point check, each as its own module under Node and
    // then Bun, so the installed tarball is the one exercised.
    const providerScenarios =
      library === 'operative-openai'
        ? [openAiScenarios, openAiResponsesScenarios]
        : library === 'operative-openrouter'
          ? [openRouterScenarios]
          : [];
    for (const [index, scenarios] of providerScenarios.entries()) {
      const scenarioFile = join(consumer, `verify-scenarios-${index}.mjs`);
      await Bun.write(scenarioFile, scenarios);
      await $`node ${scenarioFile}`.cwd(consumer);
      await $`bun ${scenarioFile}`.cwd(consumer);
    }
    const browserEntry = join(consumer, 'browser.js');
    // Credentials has no root entry, so its first subpath stands in for the root.
    const browserSpecifier =
      library === 'credentials' ? (specifiers[0] ?? packageName) : packageName;
    await Bun.write(browserEntry, `export * from ${JSON.stringify(browserSpecifier)};`);
    // The Postgres adapter loads the Node-only pg driver, so it has no browser build to check.
    if (library !== 'storage-postgres') {
      await Bun.build({ entrypoints: [browserEntry], target: 'browser' });
    }
  }
  if (library === 'armorer') await $`npm audit --omit=dev --audit-level=high`.cwd(consumer);
  // Last, so the installs the checks above make without an optional peer stay without it. Operative's
  // `./a2a` needs the SDK `verifyInstalledOperative` installed: Weft, not Operative, names that peer.
  if (
    library === 'conversationalist' ||
    library === 'operative' ||
    library === 'operative-anthropic' ||
    library === 'operative-codex' ||
    library === 'operative-gemini' ||
    library === 'operative-openai' ||
    library === 'operative-openrouter' ||
    library === 'web-push' ||
    library === 'worker-host' ||
    library === 'billing'
  ) {
    await typeCheckEntryPoints(consumer, packageName);
  }
} finally {
  await rm(consumer, { recursive: true, force: true });
}
if (receipt !== undefined) {
  // Written last, so a run that fails or is interrupted leaves no receipt.
  if (values.pack !== undefined) {
    await Bun.write(receiptFile, JSON.stringify(receipt, undefined, 2) + '\n');
  }
  process.stdout.write(
    [
      'Local candidate, unpublished: nothing was published, tagged or uploaded.',
      `package: ${receipt.name}`,
      `version: ${receipt.version}`,
      `source SHA: ${receipt.sourceSha}`,
      `integrity: ${receipt.integrity}`,
      `archive: ${tarballs[0]}`,
      '',
    ].join('\n'),
  );
}
