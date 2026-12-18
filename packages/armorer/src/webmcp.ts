import { z } from 'zod';

import type { ToolDefinition } from './core/tool-definition';
import type { Toolbox } from './toolbox-interface';

/** A JSON value returned to the browser's model context. */
export type WebMCPResult =
  null | boolean | number | string | WebMCPResult[] | { [key: string]: WebMCPResult };

/** One explicitly exposed page operation. */
export interface WebMCPTool {
  /** Public tool name. */
  name: string;
  /** Description supplied by the Armorer tool. */
  description: string;
  /** Draft-7 object input schema. */
  inputSchema: Record<string, unknown>;
  /** Execute through the owning toolbox; failures reject. */
  execute(
    input: Record<string, unknown>,
    context?: { signal?: AbortSignal },
  ): Promise<WebMCPResult>;
}

/** The browser model context subset used by this integration. */
export interface WebMCPModelContext {
  /** Register a tool for exactly the supplied signal's lifetime. */
  registerTool(tool: WebMCPTool, options: { signal: AbortSignal }): void;
}

/**
 * Expose selected tools to a browser model context. The caller owns API discovery
 * and lifetime. Unsupported browsers and already-aborted lifetimes are no-ops.
 * All names and schemas are checked before registration starts. Disposal aborts
 * only this call's registrations, including after a partial registration failure.
 */
export function registerWebMCPTools(
  toolbox: Pick<Toolbox, 'execute'> & {
    tools(): readonly Pick<ToolDefinition, 'name' | 'id' | 'description' | 'input'>[];
  },
  names: readonly string[],
  context: WebMCPModelContext | undefined,
  signal?: AbortSignal,
): () => void {
  const scope = new AbortController();
  const dispose = () => scope.abort();
  if (!context || signal?.aborted) return dispose;
  if (new Set(names).size !== names.length) throw new Error('Duplicate WebMCP tool name');
  const lifetime = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
  const tools = toolbox.tools();
  const definitions = names.map((name): WebMCPTool => {
    const matches = tools.filter((tool) => tool.name === name);
    const tool = matches[0];
    if (matches.length !== 1 || !tool || !(tool.input instanceof z.ZodObject)) {
      throw new Error(`Expected one object schema for ${name}`);
    }
    const inputSchema = z.toJSONSchema(tool.input, { target: 'draft-7', io: 'input' });
    const identifier = tool.id;
    return {
      name,
      description: tool.description,
      inputSchema,
      async execute(input, invocation) {
        const executionSignal = invocation?.signal
          ? AbortSignal.any([lifetime, invocation.signal])
          : lifetime;
        executionSignal.throwIfAborted();
        // The toolbox owns validation and transforms. Forward the original input
        // once, targeting the exact definition selected during registration.
        const outcome = await toolbox.execute(
          { name: identifier, arguments: input },
          { signal: executionSignal },
        );
        executionSignal.throwIfAborted();
        if (outcome.error) throw new Error(outcome.error.message);
        const serialized = JSON.stringify(outcome.result);
        if (serialized === undefined) throw new Error('Tool did not return a JSON result');
        return JSON.parse(serialized) as WebMCPResult;
      },
    };
  });
  try {
    for (const definition of definitions) context.registerTool(definition, { signal: lifetime });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
