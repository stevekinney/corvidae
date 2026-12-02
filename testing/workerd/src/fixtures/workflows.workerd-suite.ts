import { describe, expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

import { introspectWorkflow, introspectWorkflowInstance } from '../runtime.ts';

// The generated entry exports an instrumented subclass of each class the host names in `workflows`.
export { QuickFlow, UpstreamFlow } from './workflow-fixtures.ts';

type Instance = {
  id: string;
  status(): Promise<{ status: string; output?: unknown; error?: { message: string } }>;
  terminate(): Promise<void>;
};
type Binding = {
  create(options: { id: string }): Promise<Instance>;
  get(id: string): Promise<Instance>;
};

const flow = env['FLOW'] as Binding;
const quick = env['QUICK'] as Binding;

/** The requests the host's outbound stub has recorded. Asking does not count as a request. */
async function recordedRequests(): Promise<string[]> {
  const response = await fetch('https://upstream.test/__recorded');
  return (await response.json()) as string[];
}

async function failureOf(work: () => Promise<unknown>): Promise<Error & { status?: string }> {
  try {
    await work();
  } catch (failure) {
    return failure as Error;
  }
  throw new Error('Expected the work to reject');
}

/** Mock the first step, and disable sleeps, the way every case below starts. */
async function mockUpstream(handle: Pick<ReturnType<typeof introspectWorkflow>, 'modify'>) {
  await handle.modify(async (modifier) => {
    await modifier.mockStepResult({ name: 'fetch-upstream' }, 'mocked upstream');
    await modifier.disableSleeps();
  });
}

async function statusOf(binding: Binding, id: string) {
  const instance = await binding.get(id);
  return instance.status();
}

describe('an instance that completes', () => {
  test('starts through the binding and has its output once it completes', async () => {
    const handle = introspectWorkflowInstance(quick, 'quick-one');
    await quick.create({ id: 'quick-one' });
    await handle.waitForStatus('complete');
    const { output } = await statusOf(quick, 'quick-one');
    expect(output).toBe('forty-two');
  });

  test('uses a mocked step result, skips the sleep and makes no request', async () => {
    const handle = introspectWorkflowInstance(flow, 'mocked');
    await mockUpstream(handle);
    await flow.create({ id: 'mocked' });
    await handle.waitForStatus('complete');
    const { output } = await statusOf(flow, 'mocked');
    expect(output).toEqual({
      first: 'mocked upstream',
      second: 'summary of mocked upstream',
    });
    expect(await recordedRequests()).toEqual([]);
  });

  test('a binding handle applies to every instance the binding starts', async () => {
    const handle = introspectWorkflow(flow);
    await mockUpstream(handle);
    for (const id of ['every-one', 'every-two']) await flow.create({ id });
    for (const id of ['every-one', 'every-two']) {
      await introspectWorkflowInstance(flow, id).waitForStatus('complete');
    }
    expect(handle.get().map((instance) => instance.id)).toEqual(['every-one', 'every-two']);
    expect(await recordedRequests()).toEqual([]);
    await handle.dispose();
  });
});

describe('a mocked step error', () => {
  async function startErroring(id: string) {
    const handle = introspectWorkflowInstance(flow, id);
    await mockUpstream(handle);
    await handle.modify((modifier) =>
      modifier.mockStepError({ name: 'summarize' }, new Error('summary unavailable')),
    );
    await flow.create({ id });
    return handle;
  }

  test('errors the instance, which carries the mocked message', async () => {
    const handle = await startErroring('erroring');
    await handle.waitForStatus('errored');
    const { error } = await statusOf(flow, 'erroring');
    expect(error?.message).toBe('summary unavailable');
  });

  test('rejects a wait for complete with the status the instance reached', async () => {
    const handle = await startErroring('erroring-while-waiting');
    const failure = await failureOf(() => handle.waitForStatus('complete'));
    expect(failure.status).toBe('errored');
    expect(failure.message).toContain('errored');
    expect(failure.message).toContain('complete');
  });
});

describe('a terminated instance', () => {
  test('rejects a wait for complete with the status the instance reached', async () => {
    const handle = introspectWorkflowInstance(flow, 'terminated');
    await handle.modify((modifier) =>
      modifier.mockStepResult({ name: 'fetch-upstream' }, 'mocked upstream'),
    );
    const instance = await flow.create({ id: 'terminated' });
    // The sleep is real, so the instance is still running when it is terminated.
    await handle.waitForStatus('running');
    await instance.terminate();
    const failure = await failureOf(() => handle.waitForStatus('complete'));
    expect(failure.status).toBe('terminated');
  });
});

describe('a disposed handle', () => {
  test('leaves a new instance to run its real steps', async () => {
    const handle = introspectWorkflow(flow);
    await mockUpstream(handle);
    await flow.create({ id: 'while-mocked' });
    await introspectWorkflowInstance(flow, 'while-mocked').waitForStatus('complete');
    expect(await recordedRequests()).toEqual([]);

    await handle[Symbol.asyncDispose]();
    const instance = await flow.create({ id: 'after-dispose' });
    // The real first step fetches upstream, and the real sleep keeps the instance running.
    // Each check is a round trip to the host, so the loop yields between checks.
    let requests = await recordedRequests();
    while (requests.length === 0) requests = await recordedRequests();
    expect(requests).toEqual(['https://upstream.test/']);
    // The real sleep keeps the instance from finishing, so it is not final.
    const { status } = await statusOf(flow, 'after-dispose');
    expect(status === 'complete' || status === 'errored' || status === 'terminated').toBe(false);
    await instance.terminate();
  });
});
