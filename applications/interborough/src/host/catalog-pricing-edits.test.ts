/**
 * COR-3232 — an OpenRouter row with no listed write price carries its input price as the write
 * price, so an edit of the input price alone has to move both.
 */
import { openRouterRowsFromModels } from '@lostgradient/operative-openrouter';
import { describe, expect, test } from 'bun:test';

import { applyCatalogEdits, parseCatalogEdits } from './catalog-edits.ts';

const PATH = '/home/interborough/configuration.json';
const MODEL = 'acme/model';

/** The price of the listed row, at $10 for a million input tokens, after `edit`. */
function editedPricing(
  edit: Record<string, number>,
  listedWrite?: string,
  provider = 'openrouter',
) {
  const { rows: listed } = openRouterRowsFromModels({
    data: [
      {
        id: MODEL,
        context_length: 100_000,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        pricing: {
          prompt: '0.00001',
          completion: '0.00002',
          ...(listedWrite === undefined ? {} : { input_cache_write: listedWrite }),
        },
        supported_parameters: [],
      },
    ],
  });
  const rows = listed.map((row) => ({ ...row, provider }));
  const [edited] = applyCatalogEdits({
    edits: parseCatalogEdits(
      [
        {
          provider,
          model: MODEL,
          pricing: { outputPerMillionTokens: 20, currency: 'USD', ...edit },
        },
      ],
      PATH,
    ),
    path: PATH,
    selected: rows,
    candidates: () => rows,
    matches: (row, name) => row.model === name,
  });
  return edited!.pricing!;
}

describe('an edit of an OpenRouter row’s price', () => {
  test.each([5, 20])('moves a filled write price with an input price of %d', (input) => {
    expect(editedPricing({ inputPerMillionTokens: input })).toMatchObject({
      inputPerMillionTokens: input,
      cacheWritePerMillionTokens: input,
    });
  });

  test('takes the write price the edit states', () => {
    expect(
      editedPricing({ inputPerMillionTokens: 5, cacheWritePerMillionTokens: 7 }),
    ).toMatchObject({ inputPerMillionTokens: 5, cacheWritePerMillionTokens: 7 });
  });

  test('leaves another provider’s equal prices as they are', () => {
    expect(editedPricing({ inputPerMillionTokens: 5 }, undefined, 'openai')).toMatchObject({
      inputPerMillionTokens: 5,
      cacheWritePerMillionTokens: 10,
    });
  });

  test('keeps a write price of the row’s own', () => {
    expect(editedPricing({ inputPerMillionTokens: 5 }, '0.0000125')).toMatchObject({
      inputPerMillionTokens: 5,
      cacheWritePerMillionTokens: 12.5,
    });
  });
});
