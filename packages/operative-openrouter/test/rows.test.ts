/** `openRouterRowsFromModels` (AC6), over the recorded `/models` response and synthetic records. */
import { describe, expect, it } from 'bun:test';

import { openRouterRowsFromModels } from '../src/index.ts';
import recorded from '../src/test/openrouter-models-response.json' with { type: 'json' };

type Record_ = Record<string, unknown>;
const records = recorded.data as Record_[];
const FRESHNESS = '2026-11-29T00:00:00.000Z';

function recordOf(id: string): Record_ {
  const record = records.find((candidate) => candidate['id'] === id);
  if (!record) throw new Error(`the recording has no ${id}`);
  return record;
}

function isRouter(record: Record_): boolean {
  const { pricing } = record as { pricing?: { prompt?: string; completion?: string } };
  return pricing?.prompt === '-1' || pricing?.completion === '-1';
}

/** A minimal valid record, overridden field by field. */
function synthetic(overrides: Record_ = {}): Record_ {
  return {
    id: 'acme/model',
    context_length: 1000,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: '0.000001', completion: '0.000002' },
    top_provider: { max_completion_tokens: 500 },
    supported_parameters: [],
    ...overrides,
  };
}

describe('openRouterRowsFromModels over the recorded response', () => {
  const { rows, skipped } = openRouterRowsFromModels(recorded, { freshness: FRESHNESS });

  it('makes one row per text model, and counts every record it leaves out', () => {
    const textRecords = records.filter(
      (record) =>
        (record['architecture'] as { output_modalities: string[] }).output_modalities.includes(
          'text',
        ) && !isRouter(record),
    );

    expect(rows).toHaveLength(textRecords.length);
    expect(skipped).toBe(records.length - textRecords.length);
    expect(skipped).toBeGreaterThan(0);
    expect(rows.map((row) => row.model)).toEqual(
      textRecords.map((record) => record['id'] as string),
    );
  });

  it('leaves out every router model priced -1', () => {
    const routers = records.filter(isRouter).map((record) => record['id']);

    expect(routers).toContain('openrouter/auto');
    for (const id of routers) expect(rows.some((row) => row.model === id)).toBe(false);
  });

  it('freezes the result, its rows and their nested values', () => {
    expect(Object.isFrozen(rows)).toBe(true);
    for (const row of rows) {
      expect(Object.isFrozen(row)).toBe(true);
      expect(Object.isFrozen(row.pricing)).toBe(true);
      expect(Object.isFrozen(row.effort.degradesTo)).toBe(true);
    }
  });

  it('maps a reasoning, tool-calling, cache-writing model field by field', () => {
    const id = 'google/gemini-4-neon';
    const record = recordOf(id) as {
      context_length: number;
      top_provider: { max_completion_tokens: number };
    };
    const row = rows.find((candidate) => candidate.model === id)!;

    expect(row).toMatchObject({
      provider: 'openrouter',
      endpoint: 'chat.completions',
      model: id,
      source: 'provider-reported',
      freshness: FRESHNESS,
      contextWindowTokens: record.context_length,
      maxOutputTokens: record.top_provider.max_completion_tokens,
      tools: true,
      structuredOutput: true,
      streaming: true,
      availability: 'available',
      pricing: {
        inputPerMillionTokens: 3,
        outputPerMillionTokens: 15,
        currency: 'USD',
        cacheReadPerMillionTokens: 0.15,
        cacheWritePerMillionTokens: 0.0833333333333333,
      },
    });
    expect(row.effort.nativeMapping).toBe('native');
    expect(row.effort.portable).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(row.effort.degradesTo).toEqual({
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    });
    expect(row.modalities.text).toEqual({ input: true, output: true, sourceForms: ['inline'] });
    expect(row.modalities.image.input).toBe(true);
    expect(row.modalities.document.input).toBe(true);
    // The Chat Completions adapter sends neither audio nor video, whatever OpenRouter lists.
    expect(row.modalities.audio.input).toBe(false);
    expect(row.modalities.video.input).toBe(false);
  });

  it('declares no native decision kinds on any row', () => {
    for (const row of rows) expect(row.decisions).toBeUndefined();
  });

  it('prices per million tokens exactly, whatever the per-token string', () => {
    const prices = rows.map((row) => row.pricing!.inputPerMillionTokens);

    expect(prices.every((price) => Number.isFinite(price) && price >= 0)).toBe(true);
    // 0.000000051 USD per token is 0.051 per million, not 0.05100000000000001.
    expect(rows.find((row) => row.model === 'deepseek/deepseek-v4.1-flash')!.pricing).toMatchObject(
      {
        inputPerMillionTokens: 0.051,
      },
    );
  });
});

describe('openRouterRowsFromModels over synthetic records', () => {
  const rowsOf = (...data: unknown[]) =>
    openRouterRowsFromModels({ data }, { freshness: FRESHNESS });

  it('falls back to the context length when the provider has no completion cap', () => {
    const [row] = rowsOf(synthetic({ top_provider: { max_completion_tokens: null } })).rows;

    expect(row!.maxOutputTokens).toBe(1000);
    expect(rowsOf(synthetic({ top_provider: null })).rows[0]!.maxOutputTokens).toBe(1000);
    expect(rowsOf(synthetic({ top_provider: undefined })).rows[0]!.maxOutputTokens).toBe(1000);
  });

  it('maps supported parameters to tools, structured output and native effort', () => {
    const none = rowsOf(synthetic({ supported_parameters: ['temperature'] })).rows[0]!;
    const tools = rowsOf(synthetic({ supported_parameters: ['tools'] })).rows[0]!;
    const structured = rowsOf(synthetic({ supported_parameters: ['structured_outputs'] })).rows[0]!;
    const format = rowsOf(synthetic({ supported_parameters: ['response_format'] })).rows[0]!;
    const reasoning = rowsOf(synthetic({ supported_parameters: ['reasoning'] })).rows[0]!;

    expect([none.tools, none.structuredOutput, none.effort.nativeMapping]).toEqual([
      false,
      false,
      'unsupported',
    ]);
    expect(none.effort.portable).toEqual([]);
    expect(tools.tools).toBe(true);
    expect(structured.structuredOutput).toBe(true);
    expect(format.structuredOutput).toBe(true);
    expect(reasoning.effort.nativeMapping).toBe('native');
  });

  // This expected no write price until COR-3232 took writes out of `prompt`.
  it('omits a read price the record does not carry, and prices writes as input', () => {
    const { pricing } = rowsOf(synthetic()).rows[0]!;

    expect(pricing).toEqual({
      inputPerMillionTokens: 1,
      outputPerMillionTokens: 2,
      currency: 'USD',
      cacheWritePerMillionTokens: 1,
    });
  });

  it.each([
    { price: 'a stated write price', written: '0.00000125', expected: 1.25 },
    { price: 'a stated zero', written: '0', expected: 0 },
    { price: 'a write price that does not parse', written: 'free', expected: 1 },
    { price: 'a negative write price', written: '-1', expected: 1 },
  ])('keeps the write rate for $price', ({ written, expected }) => {
    const [row] = rowsOf(
      synthetic({
        pricing: { prompt: '0.000001', completion: '0.000002', input_cache_write: written },
      }),
    ).rows;

    expect(row!.pricing!.cacheWritePerMillionTokens).toBe(expected);
  });

  it('prices a free model at zero rather than leaving it out', () => {
    const { rows, skipped } = rowsOf(synthetic({ pricing: { prompt: '0', completion: '0' } }));

    expect(skipped).toBe(0);
    expect(rows[0]!.pricing).toMatchObject({ inputPerMillionTokens: 0, outputPerMillionTokens: 0 });
  });

  it('leaves out a model that does not output text', () => {
    const image = synthetic({
      id: 'acme/image',
      architecture: { input_modalities: ['text'], output_modalities: ['image'] },
    });
    const noArchitecture = synthetic({ id: 'acme/no-architecture', architecture: undefined });

    expect(rowsOf(image, noArchitecture, synthetic())).toMatchObject({ skipped: 2 });
    expect(rowsOf(image, noArchitecture, synthetic()).rows.map((row) => row.model)).toEqual([
      'acme/model',
    ]);
  });

  it('leaves out router models priced -1 and records missing an id, context_length or pricing', () => {
    const malformed = [
      synthetic({ id: 'acme/router', pricing: { prompt: '-1', completion: '-1' } }),
      synthetic({ id: 'acme/half-router', pricing: { prompt: '0.000001', completion: '-1' } }),
      synthetic({ id: undefined }),
      synthetic({ id: '' }),
      synthetic({ id: 7 }),
      synthetic({ id: 'acme/no-context', context_length: undefined }),
      synthetic({ id: 'acme/null-context', context_length: null }),
      synthetic({ id: 'acme/zero-context', context_length: 0 }),
      synthetic({ id: 'acme/no-pricing', pricing: undefined }),
      synthetic({ id: 'acme/null-pricing', pricing: null }),
      synthetic({ id: 'acme/no-prompt-price', pricing: { completion: '0.000002' } }),
      synthetic({ id: 'acme/text-price', pricing: { prompt: 'free', completion: '0' } }),
      null,
      'a string',
      42,
      [],
    ];

    const { rows, skipped } = rowsOf(...malformed, synthetic());

    expect(skipped).toBe(malformed.length);
    expect(rows.map((row) => row.model)).toEqual(['acme/model']);
  });

  it('counts a repeated model id once as a row and thereafter as skipped', () => {
    const { rows, skipped } = rowsOf(synthetic(), synthetic(), synthetic({ id: 'acme/other' }));

    expect(rows.map((row) => row.model)).toEqual(['acme/model', 'acme/other']);
    expect(skipped).toBe(1);
  });

  it('never throws on a body that is not a model list', () => {
    for (const body of [undefined, null, 'text', 3, [], {}, { data: 'no' }, { data: null }]) {
      expect(openRouterRowsFromModels(body)).toEqual({ rows: [], skipped: 0 });
    }
  });

  it('never throws on records whose nested fields have the wrong type', () => {
    const hostile = [
      synthetic({ architecture: 'text' }),
      synthetic({ id: 'acme/a', architecture: { output_modalities: 'text' } }),
      synthetic({ id: 'acme/b', supported_parameters: 'tools' }),
      synthetic({ id: 'acme/c', pricing: 'cheap' }),
      synthetic({ id: 'acme/d', top_provider: 'big' }),
    ];

    expect(() => rowsOf(...hostile)).not.toThrow();
    expect(rowsOf(...hostile).rows.map((row) => row.model)).toEqual(['acme/b', 'acme/d']);
  });
});
