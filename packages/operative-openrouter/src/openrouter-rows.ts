import type { Modality, ModalityMatrix } from 'conversationalist';

import {
  FULL_PARAMETER_COMPATIBILITY,
  deepFreeze,
  degradationOf,
  portableTiers,
  type BackendDescriptor,
  type EffortSupport,
} from '@lostgradient/operative/provider-kit';

/** The result of reading OpenRouter's `/models` response. */
export interface OpenRouterRowsResult {
  /** One frozen catalog row per usable text model, in the order OpenRouter listed them. */
  readonly rows: readonly BackendDescriptor[];
  /** How many records of the list produced no row: malformed, routers, non-text, or repeated ids. */
  readonly skipped: number;
}

/** Options for {@link openRouterRowsFromModels}. */
export interface OpenRouterRowsOptions {
  /** The `freshness` stamped on every row. Defaults to the time of the call. */
  readonly freshness?: string | undefined;
  /** The `source` stamped on every row. Defaults to `'provider-reported'`. */
  readonly source?: BackendDescriptor['source'] | undefined;
}

type ModalityEntry = ModalityMatrix[Modality];

const UNSUPPORTED: ModalityEntry = { input: false, output: false, sourceForms: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * A price in US dollars per token, as OpenRouter writes it (a string), as dollars per million
 * tokens. `undefined` for an absent, unparseable or negative value; OpenRouter prices a router
 * model `-1`. The result is rounded to fifteen significant digits so the multiplication leaves
 * no floating-point residue.
 */
function perMillionTokens(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const perToken = Number(value);
  if (!Number.isFinite(perToken) || perToken < 0) return undefined;
  return Number((perToken * 1_000_000).toPrecision(15));
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

// What the Chat Completions adapter can send, as OpenAI's own rows declare it: text, images
// (inline, as a data URL, or by link) and PDF documents. OpenRouter lists audio and video input
// for some models, but this provider's request mapping has no way to carry either, so a row
// never advertises them. Output is text only: the request never asks for another modality.
function modalitiesOf(inputs: readonly string[]): ModalityMatrix {
  return Object.freeze({
    text: { input: true, output: true, sourceForms: ['inline'] },
    image: inputs.includes('image')
      ? { input: true, output: false, sourceForms: ['inline', 'data-url', 'remote-url'] }
      : UNSUPPORTED,
    document: inputs.includes('file')
      ? { input: true, output: false, sourceForms: ['inline', 'data-url'] }
      : UNSUPPORTED,
    audio: UNSUPPORTED,
    video: UNSUPPORTED,
    file: UNSUPPORTED,
  });
}

// Effort goes to OpenRouter as `reasoning: { effort }` with the tier's own name, so a reasoning
// row degrades no tier and any other row has none to offer.
function effortOf(reasoning: boolean): EffortSupport {
  const degradesTo = degradationOf((tier) => (reasoning ? tier : undefined));
  return {
    portable: portableTiers(degradesTo),
    nativeMapping: reasoning ? 'native' : 'unsupported',
    degradesTo,
  };
}

function rowOf(
  record: Record<string, unknown>,
  options: { freshness: string; source: BackendDescriptor['source'] },
): BackendDescriptor | undefined {
  const { id } = record;
  if (typeof id !== 'string' || id === '') return undefined;
  const contextWindowTokens = positiveInteger(record['context_length']);
  if (contextWindowTokens === undefined) return undefined;
  const { pricing, architecture } = record;
  if (!isRecord(pricing)) return undefined;
  const input = perMillionTokens(pricing['prompt']);
  const output = perMillionTokens(pricing['completion']);
  if (input === undefined || output === undefined) return undefined;
  if (!isRecord(architecture) || !stringList(architecture['output_modalities']).includes('text')) {
    return undefined;
  }

  const supported = stringList(record['supported_parameters']);
  const topProvider = isRecord(record['top_provider']) ? record['top_provider'] : {};
  const cacheRead = perMillionTokens(pricing['input_cache_read']);
  const cacheWrite = perMillionTokens(pricing['input_cache_write']);
  const tools = supported.includes('tools');
  return {
    provider: 'openrouter',
    endpoint: 'chat.completions',
    model: id,
    aliases: [],
    lifecycle: 'stable',
    modalities: modalitiesOf(stringList(architecture['input_modalities'])),
    mimeFamilies: ['text', 'image', 'document'],
    mediaLimits: [],
    mediaCounts: [],
    providerFetchesRemoteUrls: true,
    contextWindowTokens,
    maxOutputTokens: positiveInteger(topProvider['max_completion_tokens']) ?? contextWindowTokens,
    streaming: true,
    tools,
    parallelTools: tools && supported.includes('parallel_tool_calls'),
    structuredOutput:
      supported.includes('structured_outputs') || supported.includes('response_format'),
    parameterCompatibility: FULL_PARAMETER_COMPATIBILITY,
    caching: false,
    batchInference: false,
    explicitThinkingRequest: false,
    serverSideTokenCounting: false,
    effort: effortOf(supported.includes('reasoning')),
    pricing: {
      inputPerMillionTokens: input,
      outputPerMillionTokens: output,
      currency: 'USD',
      ...(cacheRead === undefined ? {} : { cacheReadPerMillionTokens: cacheRead }),
      // An assumption about how OpenRouter bills: a model that lists no write price charges its
      // writes as input. The adapter takes writes out of `prompt`, so with no rate here they
      // would be estimated as free. A host's own price with no write rate still is.
      cacheWritePerMillionTokens: cacheWrite ?? input,
    },
    availability: 'available',
    health: 'unknown',
    source: options.source,
    freshness: options.freshness,
  };
}

/**
 * Builds catalog rows from the body of OpenRouter's `GET /api/v1/models`.
 *
 * One row for each record that lists `text` among its output modalities and carries an `id`, a
 * `context_length` and `pricing` with a non-negative `prompt` and `completion`. Router models
 * (priced `-1`), records missing any of those, non-object records, and a model id seen before are
 * left out and counted in `skipped`. It never throws: a body that is not a model list yields no
 * rows and no skips. No row declares native decision kinds, so the plugin identity digest does not
 * change with the list.
 */
export function openRouterRowsFromModels(
  response: unknown,
  options: OpenRouterRowsOptions = {},
): OpenRouterRowsResult {
  const data = isRecord(response) ? response['data'] : undefined;
  if (!Array.isArray(data)) return { rows: Object.freeze([]), skipped: 0 };
  const stamp = {
    freshness: options.freshness ?? new Date().toISOString(),
    source: options.source ?? 'provider-reported',
  };
  const rows: BackendDescriptor[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const record of data as readonly unknown[]) {
    const row = isRecord(record) ? rowOf(record, stamp) : undefined;
    if (row === undefined || seen.has(row.model)) {
      skipped += 1;
      continue;
    }
    seen.add(row.model);
    rows.push(deepFreeze(row));
  }
  return { rows: Object.freeze(rows), skipped };
}

/** Whether `body` has the shape of a model list: an object whose `data` is an array. */
export function isModelList(body: unknown): boolean {
  return isRecord(body) && Array.isArray(body['data']);
}
