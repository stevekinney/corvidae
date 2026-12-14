import { z } from 'zod';

import { createTool } from '../create-tool';
import { createToolbox } from '../create-toolbox';
import type { ToolboxEventMap } from '../event-types';
import type { Tool, ToolCallWithArguments } from '../is-tool';
import type { ToolboxEntries } from '../toolbox-contracts';
import type { AnyToolbox } from '../toolbox-interface';
import type { ToolExecutionResult } from '../types';

// Deterministic runtime services are owned by @lostgradient/lifecycle and exposed
// alongside these fixtures through armorer/testing.
export { createManualRuntimeServices } from '@lostgradient/lifecycle';
export type { ManualRuntimeServices } from '@lostgradient/lifecycle';

/** Options for a mock tool created by {@link createMockTool}. */
export type MockToolOptions<TInput = any, TOutput = any> = {
  /** Tool name, which defaults to `mock-tool`. */
  name?: string;
  /** Schema for the mock tool's arguments. Defaults to an empty object schema. */
  input?: z.ZodType<TInput>;
  /** Default execution behavior until the test sets a mock response or error. */
  impl?: (params: TInput) => Promise<TOutput> | TOutput;
};

/**
 * Creates a mock tool for testing.
 *
 * @param options - Configuration options.
 * @returns A mock Tool.
 */
export function createMockTool<TInput extends object = any, TOutput = any>(
  options: MockToolOptions<TInput, TOutput> = {},
): Tool<z.ZodType<TInput>, any, TOutput> & {
  calls: TInput[];
  mockResolve: (value: TOutput) => void;
  mockReject: (error: Error) => void;
  mockReset: () => void;
} {
  const name = options.name ?? 'mock-tool';
  const input = options.input ?? (z.object({}) as unknown as z.ZodType<TInput>);

  const calls: TInput[] = [];
  let nextImplementation: ((params: TInput) => Promise<TOutput> | TOutput) | undefined;

  const tool = createTool({
    name,
    description: 'A mock tool for testing',
    input,
    execute: async (params: TInput) => {
      calls.push(params);
      if (nextImplementation) {
        return nextImplementation(params);
      }
      if (options.impl) {
        return options.impl(params);
      }
      return undefined as unknown as TOutput;
    },
  });

  const mockTool = tool as any;
  mockTool.calls = calls;

  mockTool.mockResolve = (value: TOutput) => {
    nextImplementation = async () => value;
  };

  mockTool.mockReject = (error: Error) => {
    nextImplementation = async () => {
      throw error;
    };
  };

  mockTool.mockReset = () => {
    calls.length = 0;
    nextImplementation = undefined;
  };

  return mockTool;
}

/** Toolbox that records finished executions and can clear its history between assertions. */
export type TestRegistry = AnyToolbox & {
  history: { call: ToolCallWithArguments; result?: ToolExecutionResult; error?: unknown }[];
  clearHistory: () => void;
};

/** Records call, completion, and error events from a toolbox. */
export type ToolboxRecorder = {
  /** Recorded events in the order the toolbox emitted them. */
  events: Array<ToolboxEventMap[keyof ToolboxEventMap]>;
  /** Empties the event list while keeping the recorder subscribed. */
  clear: () => void;
};

/**
 * Creates a Toolbox instance configured for testing.
 * Records execution history.
 */
export function createTestToolbox(entries: ToolboxEntries = []): TestRegistry {
  const toolbox = createToolbox(entries);
  const history: TestRegistry['history'] = [];

  // Listen to finished events to record history.
  toolbox.addEventListener('tool.finished', (event) => {
    const { toolCall, result, error, status } = event;

    history.push({
      call: toolCall,
      result: status === 'success' ? ({ result } as any) : undefined,
      error,
    });
  });

  const testRegistry = toolbox as TestRegistry;
  testRegistry.history = history;
  testRegistry.clearHistory = () => {
    history.length = 0;
  };

  return testRegistry;
}

/** Creates a toolbox seeded with the supplied entries and records its execution history. */
export function createTestRegistry(entries: ToolboxEntries = []): TestRegistry {
  return createTestToolbox(entries);
}

/** Subscribes to call, completion, and error events on an existing toolbox. */
export function createToolboxRecorder(toolbox: AnyToolbox): ToolboxRecorder {
  const events: ToolboxRecorder['events'] = [];
  const subscriptions = [
    toolbox.addEventListener('call', (event) => {
      events.push(event);
    }),
    toolbox.addEventListener('complete', (event) => {
      events.push(event);
    }),
    toolbox.addEventListener('error', (event) => {
      events.push(event);
    }),
  ];

  return {
    events,
    clear: () => {
      events.length = 0;
    },
    [Symbol.dispose]: () => {
      subscriptions.forEach((unsubscribe) => unsubscribe());
    },
  } as ToolboxRecorder;
}
