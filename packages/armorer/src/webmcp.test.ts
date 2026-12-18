import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createTool } from './create-tool';
import { createToolbox } from './create-toolbox';
import { registerWebMCPTools, type WebMCPModelContext, type WebMCPTool } from './webmcp';

function modelContext() {
  const tools = new Map<string, WebMCPTool>();
  const context: WebMCPModelContext = {
    registerTool(tool, { signal }) {
      if (tools.has(tool.name)) throw new Error('Already registered');
      tools.set(tool.name, tool);
      signal.addEventListener('abort', () => tools.delete(tool.name), { once: true });
    },
  };
  return { tools, context };
}

function fixture() {
  let calls = 0;
  const tool = createTool({
    name: 'print',
    description: 'Print a document',
    input: z.object({
      identifier: z.uuid().describe('Document identifier'),
      copies: z.number().int().min(1).max(10),
      color: z.boolean().optional(),
    }),
    execute: async (input) => {
      calls++;
      return input;
    },
  });
  return { toolbox: createToolbox([tool]), calls: () => calls };
}
const input = { identifier: 'a54e2db2-591e-489a-bd14-a42af40c328b', copies: 2 };

describe('registerWebMCPTools', () => {
  it('preserves schema constraints and validates before invoking once', async () => {
    const { toolbox, calls } = fixture();
    const { context, tools } = modelContext();
    registerWebMCPTools(toolbox, ['print'], context);
    const tool = tools.get('print')!;
    expect(tool.description).toBe('Print a document');
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['identifier', 'copies'],
      properties: {
        identifier: { type: 'string', format: 'uuid', description: 'Document identifier' },
        copies: { type: 'integer', minimum: 1, maximum: 10 },
        color: { type: 'boolean' },
      },
    });
    expect(await rejectionOf(tool.execute({ ...input, copies: 0 }))).toBeInstanceOf(Error);
    expect(await rejectionOf(tool.execute({ ...input, identifier: 'invalid' }))).toBeInstanceOf(
      Error,
    );
    expect(calls()).toBe(0);
    expect(await tool.execute(input)).toEqual(input);
    expect(calls()).toBe(1);
  });

  it('preflights names and schemas without partial registration', () => {
    const { toolbox } = fixture();
    for (const names of [
      ['print', 'print'],
      ['print', 'missing'],
    ]) {
      const { context, tools } = modelContext();
      expect(() => registerWebMCPTools(toolbox, names, context)).toThrow();
      expect(tools.size).toBe(0);
    }
    const ambiguous = createTool({
      name: 'print',
      namespace: 'other',
      description: 'Other print',
      execute: async () => true,
    });
    const ambiguousContext = modelContext();
    expect(() =>
      registerWebMCPTools(toolbox.extend(ambiguous), ['print'], ambiguousContext.context),
    ).toThrow();
    expect(ambiguousContext.tools.size).toBe(0);
    const unsupported = createTool({
      name: 'unsupported',
      description: 'Unsupported',
      execute: async () => true,
    });
    // Normal creation eagerly serializes schemas. Supply a discovered definition
    // with an unsupported schema to exercise this boundary's own preflight.
    const definition = { ...unsupported, input: z.object({ date: z.date() }) };
    const { context, tools } = modelContext();
    expect(() =>
      registerWebMCPTools(
        { execute: toolbox.execute, tools: () => [...toolbox.tools(), definition] },
        ['print', 'unsupported'],
        context,
      ),
    ).toThrow();
    expect(tools.size).toBe(0);
  });

  it('disposes only its registrations, rolls back partial failure and re-registers', async () => {
    const { toolbox } = fixture();
    const { context, tools } = modelContext();
    const dispose = registerWebMCPTools(toolbox, ['print'], context);
    const old = tools.get('print')!;
    const unrelated = new AbortController();
    context.registerTool({ ...old, name: 'unrelated' }, { signal: unrelated.signal });
    expect(() => registerWebMCPTools(toolbox, ['unrelated'], context)).toThrow();
    dispose();
    dispose();
    expect([...tools.keys()]).toEqual(['unrelated']);
    expect(await rejectionOf(old.execute(input))).toBeInstanceOf(Error);
    registerWebMCPTools(toolbox, ['print'], context);
    expect(tools.has('print')).toBe(true);
    const other = createTool({ name: 'other', description: 'Other', execute: async () => true });
    expect(() => registerWebMCPTools(toolbox.extend(other), ['other', 'print'], context)).toThrow(
      'Already registered',
    );
    expect([...tools.keys()]).toEqual(['unrelated', 'print']);
  });

  it('handles missing APIs and aborted lifetimes without inspecting tools', () => {
    const { toolbox } = fixture();
    registerWebMCPTools(toolbox, ['missing'], undefined)();
    const { context, tools } = modelContext();
    registerWebMCPTools(toolbox, ['missing'], context, AbortSignal.abort())();
    expect(tools.size).toBe(0);
  });

  it('forwards cancellation and rejects failures and non-JSON results', async () => {
    let received: AbortSignal | undefined;
    const tool = createTool({
      name: 'wait',
      description: 'Wait',
      execute: (_input, context) => {
        received = context.signal;
        return new Promise<never>((_resolve, reject) => {
          context.signal?.addEventListener('abort', () => reject(new Error('Cancelled')), {
            once: true,
          });
        });
      },
    });
    const { context, tools } = modelContext();
    const lifetime = new AbortController();
    registerWebMCPTools(createToolbox([tool]), ['wait'], context, lifetime.signal);
    const invocation = new AbortController();
    const pending = tools.get('wait')!.execute({}, { signal: invocation.signal });
    // Cancellation before admission must also prevent execution.
    invocation.abort();
    expect(await rejectionOf(pending)).toBeInstanceOf(Error);
    if (received) expect(received.aborted).toBe(true);
    lifetime.abort();
    expect(tools.size).toBe(0);
    for (const execute of [
      async () => {
        throw new Error('Failed');
      },
      async () => 1n,
    ]) {
      const local = modelContext();
      registerWebMCPTools(
        createToolbox([createTool({ name: 'fail', description: 'Fail', execute })]),
        ['fail'],
        local.context,
      );
      expect(await rejectionOf(local.tools.get('fail')!.execute({}))).toBeInstanceOf(Error);
    }
  });
});

it('targets the selected canonical ID and applies input transforms once', async () => {
  let transformations = 0;
  const selected = createTool({
    name: 'transform',
    namespace: 'selected',
    description: 'Transform once',
    input: z.object({
      value: z.number().transform((value) => {
        transformations++;
        return value + 1;
      }),
    }),
    execute: async (value) => value,
  });
  const toolbox = createToolbox([selected]);
  const { context, tools } = modelContext();
  registerWebMCPTools(toolbox, ['transform'], context);
  expect(await tools.get('transform')!.execute({ value: 1 })).toEqual({ value: 2 });
  expect(transformations).toBe(1);
});

it('forwards disposal to an invocation already executing', async () => {
  const entered = Promise.withResolvers<AbortSignal>();
  const tool = createTool({
    name: 'pending',
    description: 'Pending operation',
    execute: async (_input, context) => {
      if (!context.signal) throw new Error('Missing signal');
      const signal = context.signal;
      entered.resolve(signal);
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Disposed')), { once: true });
      });
    },
  });
  const { context, tools } = modelContext();
  const dispose = registerWebMCPTools(createToolbox([tool]), ['pending'], context);
  const execution = tools.get('pending')!.execute({});
  const signal = await entered.promise;
  dispose();
  expect(signal.aborted).toBe(true);
  expect(await rejectionOf(execution)).toBeInstanceOf(Error);
  expect(tools.size).toBe(0);
});
