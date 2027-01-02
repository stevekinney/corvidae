/**
 * COR-3671: the limit of a wait, which a test moves turn by turn, and what a run says while it waits.
 */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { waitUntil } from '@lostgradient/testing/wait-until';

import type { World } from './worker-enrollment.test-support.ts';

/** How long one turn of the limit is, and how many make it. Ten minutes. */
const TURN = 10_000;
export const TURNS = 60;
/** Nine of the ten minutes. */
export const MOST = 54;
/** How often a host renews the lease of its process, and then looks at its Workers again. */
export const RENEWAL = 10_000;

/** The timers of a host, of which those that count a wait go off when a test says so. */
export function createTurns() {
  const real = createDefaultRuntimeServices().timers;
  const counted = new Set<object>();
  let begun = 0;
  const timers: typeof real = {
    ...real,
    setTimeout: (run, milliseconds) => {
      if (milliseconds !== TURN) return real.setTimeout(run, milliseconds);
      const handle = { run };
      begun += 1;
      counted.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      if (!counted.delete(handle as object)) real.clearTimeout(handle);
    },
  };
  return {
    timers,
    /** How many waits are counted now. */
    counting: () => counted.size,
    /** Does `change`, and waits until a wait is counted anew for it, in place of the turn before. */
    async anew(change: () => unknown): Promise<void> {
      const before = begun;
      await change();
      await waitUntil(() => begun > before, { message: 'the wait to be counted anew' });
    },
    /** Lets `turns` turns pass, each once the one before it was looked at. */
    async pass(turns: number): Promise<void> {
      for (let turn = 0; turn < turns; turn += 1) {
        await waitUntil(() => counted.size > 0, { message: `turn ${turn} to be counted` });
        const due = [...counted] as { readonly run: () => void }[];
        counted.clear();
        for (const { run } of due) run();
      }
    },
  };
}

/** An operation as the person at a one-person install asks for it, or as the holder of `key`. */
export async function ask(
  world: World,
  method: string,
  params: object,
  headers: Record<string, string> = {},
): Promise<any> {
  // Weft's own operations have another door.
  const path = method.startsWith('weft.') ? '/jsonrpc' : '/bureau/jsonrpc';
  const response = await fetch(new URL(path, world.host().url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const answered = (await response.json()) as { result?: unknown };
  if (answered.result === undefined) throw new Error(`${method}: ${JSON.stringify(answered)}`);
  return answered.result;
}

type Shown = {
  readonly status: string;
  readonly statusMessage: string | null;
  readonly worker?: {
    readonly installationId: string;
    readonly label: string;
    readonly connection: string;
    readonly billing: string;
  };
  readonly waiting?: { readonly reason: string; readonly message: string };
};

/** What `bureau.tasks.get` and `list` both say of a run, which is one thing. */
export async function shown(
  world: World,
  taskId: string,
  headers?: Record<string, string>,
): Promise<Shown> {
  const one = await ask(world, 'bureau.tasks.get', { taskId }, headers);
  const page = await ask(world, 'bureau.tasks.list', { limit: 100 }, headers);
  const listed = (page.tasks as (Shown & { id: string })[]).find(({ id }) => id === taskId);
  const facts = ({ status, statusMessage, worker, waiting }: Shown): Shown => ({
    status,
    statusMessage,
    ...(worker === undefined ? {} : { worker }),
    ...(waiting === undefined ? {} : { waiting }),
  });
  const [got, found] = [facts(one), listed && facts(listed)];
  if (!Bun.deepEquals(got, found))
    throw new Error(`get says ${JSON.stringify(got)}, and list ${JSON.stringify(found)}`);
  return got;
}

/** Waits until a run says that it waits for `reason`, and answers the words it says it in. */
export async function waitingFor(world: World, run: string, reason: string): Promise<string> {
  let message = '';
  await waitUntil(
    async () => {
      const task = await ask(world, 'bureau.tasks.get', { taskId: run });
      message = task.waiting?.message ?? '';
      return task.waiting?.reason === reason;
    },
    { message: `${run} to wait as ${reason}` },
  );
  return message;
}
