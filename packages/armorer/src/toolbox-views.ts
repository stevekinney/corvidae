import type { AnthropicTool } from './adapters/anthropic/types';
import type { GeminiTool } from './adapters/gemini/types';
import type { OpenAIResponsesTool, OpenAITool } from './adapters/openai/types';
import { formatToolName } from './core/identity';
import type { InspectorDetailLevel, RegistryInspection } from './core/inspect';
import { inspectRegistry } from './core/inspect';
import type { AnyToolDefinition } from './core/tool-definition';
import type { RuntimeToolContext, ToolConfiguration } from './is-tool';
import { createToolCallSecrets } from './secrets';
import type {
  SerializedToolbox,
  SerializedToolboxJSONSchema,
  ToolboxEntries,
  ToolboxOptions,
} from './toolbox-contracts';
import { normalizeToolCallArguments } from './toolbox-normalization';
import type { AvailableTools, ToolsFromEntries } from './toolbox-type-inference';
import type { ToolProvider } from './types';

type ToolboxViewContext<TEntries extends ToolboxEntries> = {
  readonly listTools: () => ToolsFromEntries<TEntries>;
  readonly listAvailableTools: () => Promise<AvailableTools<ToolsFromEntries<TEntries>>>;
  readonly listDefinitions: () => AnyToolDefinition[];
  readonly listAvailableDefinitions: () => Promise<AnyToolDefinition[]>;
  readonly getTool: (nameOrId: string) => ToolsFromEntries<TEntries>[number] | undefined;
  readonly storedConfigurations: () => readonly ToolConfiguration[];
  readonly createImportedExecute: (toolName: string) => ToolConfiguration['execute'];
  readonly serializeConfiguration: (
    configuration: ToolConfiguration,
  ) => SerializedToolboxJSONSchema[number];
  readonly runTool: (
    tool: ToolsFromEntries<TEntries>[number],
    parameters: unknown,
    context: unknown,
  ) => Promise<unknown>;
};

export function createToolboxViews<const TEntries extends ToolboxEntries>(
  context: ToolboxViewContext<TEntries>,
) {
  function tools(): ToolsFromEntries<TEntries> {
    return context.listTools();
  }

  function getTool(nameOrId: string): ToolsFromEntries<TEntries>[number] | undefined {
    return context.getTool(nameOrId);
  }

  function getMissingTools(names: string[]): string[] {
    return names.filter((name) => !context.getTool(name));
  }

  function hasAllTools(names: string[]): boolean {
    return names.every((name) => context.getTool(name));
  }

  async function getAvailable(): Promise<AvailableTools<ToolsFromEntries<TEntries>>> {
    return context.listAvailableTools();
  }

  function inspect(detailLevel: InspectorDetailLevel = 'standard'): RegistryInspection {
    return inspectRegistry(context.listDefinitions(), detailLevel);
  }

  async function toOpenAITools(): Promise<OpenAITool[]> {
    const { toOpenAITools: convertToOpenAITools } = await import('./adapters/openai');
    return convertToOpenAITools(await context.listAvailableDefinitions());
  }

  async function toOpenAIResponsesTools(): Promise<OpenAIResponsesTool[]> {
    const { toOpenAIResponsesTools: convertToOpenAIResponsesTools } =
      await import('./adapters/openai');
    return convertToOpenAIResponsesTools(await context.listAvailableDefinitions());
  }

  async function toAnthropicTools(): Promise<AnthropicTool[]> {
    const { toAnthropicTools: convertToAnthropicTools } = await import('./adapters/anthropic');
    return convertToAnthropicTools(await context.listAvailableDefinitions());
  }

  async function toGeminiTools(): Promise<GeminiTool[]> {
    const { toGeminiTools: convertToGeminiTools } = await import('./adapters/gemini');
    return convertToGeminiTools(await context.listAvailableDefinitions());
  }

  async function toProvider(
    provider: ToolProvider,
    adapterOptions?: unknown,
  ): Promise<OpenAITool[] | AnthropicTool[] | GeminiTool[]> {
    const availableTools = await context.listAvailableDefinitions();
    switch (provider) {
      case 'openai': {
        const { openAIToolAdapter } = await import('./adapters/openai');
        return openAIToolAdapter.export(
          availableTools,
          normalizeNamingOptions(adapterOptions, 'OpenAI'),
        );
      }
      case 'anthropic': {
        const { anthropicToolAdapter } = await import('./adapters/anthropic');
        return anthropicToolAdapter.export(
          availableTools,
          normalizeNamingOptions(adapterOptions, 'Anthropic'),
        );
      }
      case 'gemini': {
        const { geminiToolAdapter } = await import('./adapters/gemini');
        return geminiToolAdapter.export(
          availableTools,
          normalizeNamingOptions(adapterOptions, 'Gemini'),
        );
      }
      default:
        return Promise.reject(new Error('Unsupported provider.'));
    }
  }

  function asExecuteResolver(): NonNullable<ToolboxOptions['getTool']> {
    return (configuration) => {
      const sourceTool =
        (configuration.id === undefined ? undefined : context.getTool(configuration.id)) ??
        context.getTool(configuration.name);
      if (!sourceTool) return context.createImportedExecute(configuration.name);
      return async (parameters, toolContext) => {
        return context.runTool(
          sourceTool,
          parameters,
          requireRuntimeToolContext(toolContext, sourceTool, parameters),
        );
      };
    };
  }

  function toJSON(): SerializedToolbox;
  function toJSON(options: { format: 'configuration' }): SerializedToolbox;
  function toJSON(options: { format: 'json-schema' }): SerializedToolboxJSONSchema;
  function toJSON(options?: {
    format?: 'configuration' | 'json-schema';
  }): SerializedToolbox | SerializedToolboxJSONSchema {
    if (options?.format === 'json-schema') {
      return context
        .storedConfigurations()
        .map((configuration) => context.serializeConfiguration(configuration));
    }
    return context.storedConfigurations();
  }

  return {
    tools,
    getTool,
    getMissingTools,
    hasAllTools,
    getAvailable,
    inspect,
    toProvider,
    toOpenAITools,
    toOpenAIResponsesTools,
    toAnthropicTools,
    toGeminiTools,
    asExecuteResolver,
    toJSON,
  };
}

export function requireRuntimeToolContext(
  value: unknown,
  tool: ToolsFromEntries<ToolboxEntries>[number],
  parameters: unknown,
): RuntimeToolContext {
  const secrets = createToolCallSecrets({
    configuration: tool.configuration,
    toolName: formatToolName(tool.identity),
  });
  if (isRuntimeToolContext(value)) {
    // A context built before `resolveSecret` existed still gets the gate, not a TypeError.
    return typeof Reflect.get(value, 'resolveSecret') === 'function'
      ? value
      : { ...value, resolveSecret: (reference: string) => secrets.resolve(reference) };
  }
  const record = isRecord(value) ? value : {};
  const dispatch = Reflect.get(record, 'dispatch');
  return {
    ...record,
    dispatch: typeof dispatch === 'function' ? (event: Event) => dispatch(event) : () => true,
    progress: () => undefined,
    resolveSecret: (reference: string) => secrets.resolve(reference),
    toolCall: {
      id: '',
      name: formatToolName(tool.identity),
      arguments: normalizeToolCallArguments(parameters),
    },
    configuration: tool.configuration,
  };
}

function isRuntimeToolContext(value: unknown): value is RuntimeToolContext {
  if (!isRecord(value)) return false;
  return (
    typeof value['dispatch'] === 'function' &&
    typeof value['progress'] === 'function' &&
    isRecord(value['toolCall']) &&
    isRecord(value['configuration'])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeNamingOptions(
  value: unknown,
  provider: string,
): { naming?: 'default' | 'safe-id' } | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`${provider} adapter options must be an object.`);
  }
  if (!('naming' in value) || value.naming === undefined) return {};
  if (value.naming === 'default' || value.naming === 'safe-id') return { naming: value.naming };
  throw new TypeError(`${provider} adapter option naming must be "default" or "safe-id".`);
}
