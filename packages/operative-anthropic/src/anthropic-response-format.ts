import { ProviderError, type ResponseFormat } from '@lostgradient/operative/provider-kit';

export interface AnthropicOutputFormat {
  type: 'json_schema';
  schema: Record<string, unknown>;
}

/** Maps a step's schema to Anthropic's native format, preserving local output validation. */
export async function resolveAnthropicResponseFormat(
  responseFormat: ResponseFormat | undefined,
): Promise<AnthropicOutputFormat | undefined> {
  if (responseFormat === undefined || responseFormat.type === 'text') return undefined;
  if (responseFormat.type !== 'json_schema') {
    throw new ProviderError({
      provider: 'anthropic',
      cause: undefined,
      message:
        '[provider:anthropic] Unsupported response format; use json_schema with an object schema or text.',
    });
  }

  // Capture caller-owned data before loading the optional SDK on the first schema request.
  const schema = structuredClone(responseFormat.schema);
  if (schema['type'] !== 'object') {
    throw new ProviderError({
      provider: 'anthropic',
      cause: undefined,
      message: '[provider:anthropic] A json_schema response format requires an object root schema.',
    });
  }
  try {
    // The public helper closes objects and moves unsupported constraints into descriptions.
    // Operative still validates the original schema after generation.
    const { jsonSchemaOutputFormat } = await import('@anthropic-ai/sdk/helpers/json-schema');
    const format = jsonSchemaOutputFormat({ ...schema, type: 'object' });
    return { type: 'json_schema', schema: format.schema };
  } catch (cause) {
    throw new ProviderError({
      provider: 'anthropic',
      cause,
      message:
        '[provider:anthropic] Could not prepare the json_schema response format with the Anthropic SDK.',
    });
  }
}
