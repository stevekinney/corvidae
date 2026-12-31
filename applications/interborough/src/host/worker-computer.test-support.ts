/**
 * COR-3669: the real `corvidae-worker`, as processes with a home each, an empty `HOME`, and one fake
 * provider on loopback that they all call and that counts what it is asked. Nothing here reads or
 * writes the home of whoever runs the test.
 */
import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Peer, World } from './worker-enrollment.test-support.ts';
import type { ModelWorld } from './worker-model-step.test-support.ts';

/** The command as shipped, with only its provider and its machine check pointed at a test. */
const entry = join(import.meta.dir, '../../../personal-worker/src/run-entry.test-support.ts');

/** The model every Worker here is started with. */
export const MODEL = 'key-model';

/** One request that would have been paid for. */
type Asked = { readonly body: Record<string, unknown>; readonly authorization: string };

/** What the provider answers a model call with. */
const answerOf = (text: string) => ({
  id: 'resp_test',
  object: 'response',
  created_at: 1,
  model: MODEL,
  status: 'completed',
  error: null,
  incomplete_details: null,
  output: [
    {
      type: 'message',
      id: 'msg_test',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    },
  ],
  usage: {
    input_tokens: 11,
    input_tokens_details: { cached_tokens: 4 },
    output_tokens: 7,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 18,
  },
});

/** The provider and the computers of one test. Disposing it ends every process it started. */
export async function openComputers() {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-model-worker-'));
  /** Every model call, in the order they arrived. */
  const asked: Asked[] = [];
  /** Everything each program printed. */
  const printed: string[] = [];
  /** Held before a model call is answered, while a test says so. */
  const gate: {
    wait: (() => Promise<void>) | undefined;
    /** What the provider says to a request that holds `question`, in place of its usual answer. */
    says: { readonly question: string; readonly text: string } | undefined;
  } = { wait: undefined, says: undefined };
  const children: { kill(signal: NodeJS.Signals): void; exited: Promise<number> }[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // A test holds a call for longer than Bun would keep a silent connection.
    idleTimeout: 0,
    async fetch(request) {
      const target = request.headers.get('x-target') ?? request.url;
      if (!target.endsWith('/responses'))
        return Response.json({
          object: 'list',
          data: [{ id: MODEL, object: 'model', created: 1, owned_by: 'test' }],
        });
      const body = (await request.json()) as Record<string, unknown>;
      asked.push({ body, authorization: request.headers.get('authorization') ?? '' });
      await gate.wait?.();
      const { says } = gate;
      const special = says !== undefined && JSON.stringify(body).includes(says.question);
      return Response.json(answerOf(special ? says.text : 'The answer of the Worker.'));
    },
  });

  /** A computer whose Worker is paired at `world` by `actor` and connected to the provider. */
  async function computer(
    world: World & Partial<Pick<ModelWorld, 'choose'>>,
    name: string,
    providerKey: string,
    actor = 'local',
  ) {
    const home = join(directory, name);
    const user = join(directory, `${name}-user`);
    await mkdir(user);

    function start(argumentList: readonly string[], input?: string) {
      const child = spawnWithHangGuard(
        [process.execPath, entry, provider.url.origin, ...argumentList, '--home', home],
        {
          cwd: directory,
          env: {
            PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
            HOME: user,
            TMPDIR: directory,
          },
          stdin: input === undefined ? 'ignore' : new Blob([input]),
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      children.push(child);
      const seen = { output: '', errors: '' };
      const read = async (stream: ReadableStream<Uint8Array>, into: 'output' | 'errors') => {
        const decoder = new TextDecoder();
        for await (const chunk of stream) seen[into] += decoder.decode(chunk, { stream: true });
      };
      const finished = Promise.all([
        child.exited,
        read(child.stdout, 'output'),
        read(child.stderr, 'errors'),
      ]).then(([exit]) => {
        printed.push(seen.output, seen.errors);
        return { exit, ...seen };
      });
      return { child, seen, finished };
    }

    expect(await start(['init']).finished).toMatchObject({ exit: 0 });
    // Every computer has the same name, so nothing but the installation tells two apart.
    const issued = await world.code(actor, 'laptop');
    const earlier = await world.list(actor);
    const before = new Set(earlier.map((worker) => worker.installationId));
    const pair = ['pair', '--origin', issued.origin, '--scope', issued.scopeId];
    expect(
      await start([...pair, '--code-stdin', '--yes'], `${issued.code}\n`).finished,
    ).toMatchObject({ exit: 0 });
    expect(
      await start(['connect', '--provider', 'openai', '--key-stdin'], `${providerKey}\n`).finished,
    ).toMatchObject({ exit: 0 });
    const later = await world.list(actor);
    const { installationId } = later.find((worker) => !before.has(worker.installationId))!;
    const state = async () => {
      const workers = await world.list(actor);
      return workers.find((worker) => worker.installationId === installationId)?.presence?.state;
    };
    const becomes = (wanted: string) =>
      waitUntil(async () => (await state()) === wanted, { message: `the Worker to be ${wanted}` });

    return {
      home,
      installationId,
      becomes,
      /** Starts the Worker, and waits until it is connected. */
      async run() {
        const running = start(['run', '--provider', 'openai', '--model', MODEL]);
        await becomes('connected');
        return {
          ...running,
          /** Ends it at once, as a crash or a pulled plug does. */
          async kill() {
            running.child.kill('SIGKILL');
            await running.finished;
          },
        };
      },
      /** Sends every later step of `world` to this Worker. */
      chosen(): void {
        world.choose?.({ installationId } as Peer, { model: MODEL });
      },
      /** The pairing key, as the Worker keeps it. */
      async pairingKeys(): Promise<string[]> {
        const names = await readdir(join(home, 'secrets'));
        return Promise.all(names.map((file) => readFile(join(home, 'secrets', file), 'utf8')));
      },
    };
  }

  return {
    asked,
    printed,
    gate,
    computer,
    async [Symbol.asyncDispose](): Promise<void> {
      for (const child of children) child.kill('SIGKILL');
      await Promise.all(children.map(({ exited }) => exited));
      await provider.stop(true);
      await rm(directory, { recursive: true, force: true });
    },
  };
}
