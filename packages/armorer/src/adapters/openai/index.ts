import type { SerializedToolDefinition } from '../../core/serialization';
import type { AnyToolDefinition } from '../../core/tool-definition';
import type { ToolResultPart } from '../../protocol';
import type { ImportedToolConfiguration } from '../../toolbox-type-inference';
import { isAsyncIterable } from '../../type-guards';
import type { ToolCallInput, ToolResultLike } from '../../types';
import { importToolSchema } from '../imported-schema';
import {
  assertDistinctNamespacedToolNames,
  createProviderToolNameMapper,
  toNamespacedToolName,
  toProviderToolName,
} from '../provider-tool-names';
import {
  type AdapterInput,
  isSingleInput,
  normalizeToSerializedDefinitions,
  type ToolRegistryLike,
} from '../shared';
import { textOfToolResultParts, toolResultParts } from '../tool-result-parts';
import type {
  JSONSchema,
  OpenAIResponsesTool,
  OpenAITool,
  OpenAIToolCall,
  OpenAIToolMessage,
} from './types';

export type {
  JSONSchema,
  OpenAIFunction,
  OpenAIResponsesTool,
  OpenAITool,
  OpenAIToolCall,
  OpenAIToolMessage,
} from './types';

export interface OpenAIAdapterOptions {
  /**
   * Strategy for naming tools in OpenAI format.
   * - 'default': Use tool name (identity.name), prefixed `<namespace>__` outside the default
   *   namespace (`toNamespacedToolName`), which the toolbox resolves back to the tool.
   * - 'safe-id': Use the tool ID (`namespace:name@version`) encoded as a legal provider name,
   *   which keeps same-named tools from different namespaces apart. Pass
   *   `createNameMapper(tools)` to `parseOpenAIToolCalls` to map a call back to the id.
   */
  naming?: 'default' | 'safe-id';
}

type OpenAIToolCallSource =
  | OpenAIToolCall[]
  | { tool_calls?: OpenAIToolCall[] | null | undefined }
  | {
      message?: { tool_calls?: OpenAIToolCall[] | null | undefined } | null | undefined;
    }
  | {
      choices?:
        | ReadonlyArray<{
            message?: { tool_calls?: OpenAIToolCall[] | null | undefined } | null | undefined;
          }>
        | undefined;
    }
  | undefined
  | null;

/**
 * Maps a tool ID to an OpenAI-safe name (sanitized).
 */
export function mapToOpenAIName(toolId: string): string {
  return toProviderToolName(toolId);
}

/**
 * Creates a mapping function to resolve OpenAI-safe names back to tool IDs.
 */
export function createNameMapper(
  tools: (SerializedToolDefinition | AnyToolDefinition)[],
): (name: string) => string {
  return createProviderToolNameMapper(tools);
}

/**
 * Converts Toolbox tools to OpenAI Chat Completions API format.
 *
 * @example
 * ```ts
 * import { toOpenAITools } from 'armorer';
 *
 * // Single tool
 * const tool = toOpenAITools(myTool);
 *
 * // Multiple tools
 * const tools = toOpenAITools([tool1, tool2]);
 *
 * // From registry
 * const tools = toOpenAITools(toolbox);
 *
 * // Use with OpenAI SDK
 * const response = await openai.chat.completions.create({
 *   model: 'gpt-4',
 *   messages,
 *   tools: toOpenAITools(toolbox),
 * });
 * ```
 */
export function toOpenAITools(
  tool: SerializedToolDefinition | AnyToolDefinition,
  options?: OpenAIAdapterOptions,
): OpenAITool;
export function toOpenAITools(
  tools: (SerializedToolDefinition | AnyToolDefinition)[],
  options?: OpenAIAdapterOptions,
): OpenAITool[];
export function toOpenAITools(
  registry: ToolRegistryLike,
  options?: OpenAIAdapterOptions,
): OpenAITool[];
export function toOpenAITools(
  input: AdapterInput,
  options?: OpenAIAdapterOptions,
): OpenAITool | OpenAITool[];
export function toOpenAITools(
  input: AdapterInput,
  options?: OpenAIAdapterOptions,
): OpenAITool | OpenAITool[] {
  const definitions = normalizeToSerializedDefinitions(input);
  if (options?.naming !== 'safe-id') assertDistinctNamespacedToolNames(definitions);
  const converted = definitions.map((def) => convertToOpenAI(def, options));

  return isSingleInput(input) ? converted[0]! : converted;
}

/**
 * Converts Toolbox tools to OpenAI Responses API function tools: the same names, descriptions and
 * schemas as {@link toOpenAITools}, flattened as the Responses API expects.
 *
 * @example
 * ```ts
 * const response = await openai.responses.create({
 *   model: 'gpt-5',
 *   input,
 *   tools: toOpenAIResponsesTools(toolbox),
 * });
 * ```
 */
export function toOpenAIResponsesTools(
  tool: SerializedToolDefinition | AnyToolDefinition,
  options?: OpenAIAdapterOptions,
): OpenAIResponsesTool;
/** Converts a list of tool definitions to OpenAI Responses API function tools. */
export function toOpenAIResponsesTools(
  tools: (SerializedToolDefinition | AnyToolDefinition)[],
  options?: OpenAIAdapterOptions,
): OpenAIResponsesTool[];
/** Converts a registry or toolbox to OpenAI Responses API function tools. */
export function toOpenAIResponsesTools(
  registry: ToolRegistryLike,
  options?: OpenAIAdapterOptions,
): OpenAIResponsesTool[];
/** Converts supported adapter input, preserving single-tool or list result shape. */
export function toOpenAIResponsesTools(
  input: AdapterInput,
  options?: OpenAIAdapterOptions,
): OpenAIResponsesTool | OpenAIResponsesTool[];
export function toOpenAIResponsesTools(
  input: AdapterInput,
  options?: OpenAIAdapterOptions,
): OpenAIResponsesTool | OpenAIResponsesTool[] {
  const converted = toOpenAITools(input, options);
  return Array.isArray(converted) ? converted.map(toResponsesTool) : toResponsesTool(converted);
}

function toResponsesTool(tool: OpenAITool): OpenAIResponsesTool {
  return { type: 'function', ...tool.function };
}

export function fromOpenAITools(tool: OpenAITool): ImportedToolConfiguration;
export function fromOpenAITools(tools: readonly OpenAITool[]): ImportedToolConfiguration[];
export function fromOpenAITools(
  input: OpenAITool | readonly OpenAITool[],
): ImportedToolConfiguration | ImportedToolConfiguration[] {
  const tools = Array.isArray(input) ? input : [input];
  const converted = tools.map(convertFromOpenAI);
  return Array.isArray(input) ? converted : converted[0]!;
}

/**
 * Parses OpenAI tool calls into Toolbox ToolCallInput objects.
 *
 * @example
 * ```ts
 * const completion = await openai.chat.completions.create({...});
 * const toolCalls = parseOpenAIToolCalls(completion.choices[0].message.tool_calls);
 * const results = await toolbox.execute(toolCalls);
 * ```
 */
export function parseOpenAIToolCalls(
  toolCalls: OpenAIToolCallSource,
  mapper?: (name: string) => string,
): ToolCallInput[] {
  const resolvedToolCalls = extractOpenAIToolCalls(toolCalls);
  if (!resolvedToolCalls || !Array.isArray(resolvedToolCalls)) {
    return [];
  }

  return resolvedToolCalls.map((call) => {
    let args: unknown = {};
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      // Keep empty object if parsing fails
    }

    const name = call.function.name;
    const resolvedName = mapper ? mapper(name) : name;

    return {
      id: call.id,
      name: resolvedName,
      arguments: args,
    };
  });
}

/**
 * Formats Toolbox ToolResults into OpenAI tool messages.
 *
 * @example
 * ```ts
 * const results = await toolbox.execute(toolCalls);
 * const messages = formatOpenAIToolResults(results);
 * // Add messages to conversation history
 * ```
 */
export function formatOpenAIToolResults(
  results: ToolResultLike | ToolResultLike[],
): OpenAIToolMessage[] {
  const list = Array.isArray(results) ? results : [results];
  return list.map((result) => {
    if (getStreamingPayload(result)) {
      throw new Error(
        'formatOpenAIToolResults does not support streaming results. Use formatOpenAIToolResultsAsync or execute without { stream: true }.',
      );
    }
    const parts = toolResultParts(result);
    const content =
      parts === undefined
        ? stringifyToolContent(result.content)
        : textOfToolResultPartsWithOutcome(result, parts);

    return {
      role: 'tool',
      tool_call_id: getToolCallId(result),
      content,
    };
  });
}

/**
 * Async variant of `formatOpenAIToolResults(...)` that supports streaming results.
 * Streaming payloads are collected into arrays before serialization.
 */
export async function formatOpenAIToolResultsAsync(
  results: ToolResultLike | ToolResultLike[],
): Promise<OpenAIToolMessage[]> {
  const list = Array.isArray(results) ? results : [results];
  const messages = await Promise.all(
    list.map(async (result) => {
      const stream = getStreamingPayload(result) ?? null;
      const contentSource = stream !== null ? await collectAsyncIterable(stream) : result.content;
      const parts = stream === null ? toolResultParts(result) : undefined;
      return {
        role: 'tool' as const,
        tool_call_id: getToolCallId(result),
        content:
          parts === undefined
            ? stringifyToolContent(contentSource)
            : textOfToolResultPartsWithOutcome(result, parts),
      };
    }),
  );
  return messages;
}

export const openAIToolAdapter = {
  export: toOpenAITools,
  import: fromOpenAITools,
  parseCalls: parseOpenAIToolCalls,
  formatResults: formatOpenAIToolResults,
  formatResultsAsync: formatOpenAIToolResultsAsync,
} as const;

function convertToOpenAI(
  tool: SerializedToolDefinition,
  options?: OpenAIAdapterOptions,
): OpenAITool {
  const parameters = stripSchemaId(tool.input);
  const name =
    options?.naming === 'safe-id' ? mapToOpenAIName(tool.id) : toNamespacedToolName(tool.identity);
  return {
    type: 'function',
    function: {
      name,
      description: tool.display.description,
      parameters,
      strict: true,
    },
  };
}

function convertFromOpenAI(tool: OpenAITool): ImportedToolConfiguration {
  return {
    name: tool.function.name,
    description: tool.function.description,
    input: importToolSchema(tool.function.parameters),
  };
}

function stripSchemaId(schema: JSONSchema): JSONSchema {
  if (!schema || typeof schema !== 'object') return schema;
  const copy = { ...(schema as Record<string, unknown>) } as JSONSchema;
  if ('$schema' in copy) {
    delete (copy as Record<string, unknown>)['$schema'];
  }
  return copy;
}

/**
 * A result's parts as the text of a tool message. A tool message has no field for the outcome, so
 * a non-success result leads with its canonical payload (`content` is `null`; the parts follow), as
 * Conversationalist's OpenAI adapter exports it.
 */
function textOfToolResultPartsWithOutcome(
  result: ToolResultLike,
  parts: readonly ToolResultPart[],
): string {
  const text = textOfToolResultParts('OpenAI', parts);
  if (result.outcome === 'success') return text;
  const payload = {
    outcome: result.outcome,
    content: null,
    ...(result.error ? { error: result.error } : {}),
    ...(result.action ? { action: result.action } : {}),
  };
  return `${JSON.stringify(payload)}\n\n${text}`;
}

function stringifyToolContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (content === undefined || content === null) {
    return 'null';
  }
  try {
    const serialized = JSON.stringify(content);
    // JSON.stringify(Symbol()) and JSON.stringify(() => {}) return undefined.
    // Fall back to String(...) so provider payloads stay string-typed.
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return serialized ?? String(content);
  } catch {
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return String(content);
  }
}

function extractOpenAIToolCalls(input: OpenAIToolCallSource): OpenAIToolCall[] | undefined | null {
  if (!input) {
    return input;
  }
  if (Array.isArray(input)) {
    return input;
  }
  if ('tool_calls' in input) {
    return input.tool_calls;
  }
  if ('message' in input) {
    return input.message?.tool_calls;
  }
  if ('choices' in input) {
    return input.choices?.[0]?.message?.tool_calls;
  }
  return undefined;
}

function getToolCallId(result: ToolResultLike): string {
  return 'toolCallId' in result ? result.toolCallId : result.callId;
}

function getStreamingPayload(result: ToolResultLike): AsyncIterable<unknown> | undefined {
  if ('stream' in result && isAsyncIterable(result.stream)) {
    return result.stream;
  }
  if ('result' in result && isAsyncIterable(result.result)) {
    return result.result;
  }
  return undefined;
}

async function collectAsyncIterable(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}
