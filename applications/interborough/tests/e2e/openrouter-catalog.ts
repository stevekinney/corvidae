/**
 * An OpenRouter catalog of 300 rows, for the specifications that look at what a long provider list
 * does to Settings › Models and to the agent editor's model picker (COR-2861). OpenRouter lists
 * hundreds of models and the host's own catalog does not, so the rows are made here and handed to
 * the page in place of what the host answers. Each model is named `<vendor>/<model>`, as OpenRouter
 * names them, so the picker and the table meet the second slash a reference holds.
 */
import type { Page } from '@playwright/test';

/** How many OpenRouter rows the fixture holds, the size of a real list. */
export const OPENROUTER_ROW_COUNT = 300;

/** The row a reference in an agent file names: `openrouter/anthropic/claude-sonnet-4.5`. */
export const OPENROUTER_SONNET = 'anthropic/claude-sonnet-4.5';

const VENDORS = [
  'anthropic',
  'openai',
  'google',
  'meta-llama',
  'mistralai',
  'deepseek',
  'qwen',
  'cohere',
] as const;

/** The model IDs of the fixture: Sonnet first, then `<vendor>/model-<n>` in OpenRouter's style. */
export function openRouterModelIds(count = OPENROUTER_ROW_COUNT): readonly string[] {
  return Array.from({ length: count }, (_, index) =>
    index === 0
      ? OPENROUTER_SONNET
      : `${VENDORS[index % VENDORS.length] ?? 'vendor'}/model-${String(index)}${index % 7 === 0 ? ':free' : ''}`,
  );
}

/** The rows as the host's providers route lists them, for Settings › Models. */
export function openRouterProviderModels(count = OPENROUTER_ROW_COUNT) {
  return openRouterModelIds(count).map((model, index) => ({
    provider: 'openrouter',
    model,
    aliases: [],
    contextWindowTokens: 32_000 + (index % 10) * 16_000,
    maxOutputTokens: 8_000,
    streaming: true,
    tools: index % 3 !== 0,
    structuredOutput: index % 2 === 0,
    images: index % 5 === 0,
    off: false,
  }));
}

/**
 * The rows as `bureau.agents.catalog` lists them, for the agent editor's picker: each is `template`,
 * a row the host really lists, with the provider and the model replaced, so the row has every field
 * the page reads.
 */
export function openRouterCatalogModels(
  template: Record<string, unknown>,
  count = OPENROUTER_ROW_COUNT,
) {
  return openRouterModelIds(count).map((model) => ({
    ...template,
    provider: 'openrouter',
    model,
    aliases: [],
    availability: 'available',
  }));
}

/** Answers the host's providers with OpenRouter connected and the fixture's rows, beside what the host lists. */
export async function withOpenRouterConnected(page: Page): Promise<void> {
  await page.route('**/host/providers', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as {
      providers: { name: string; configured?: boolean; hasKey?: boolean; connected?: boolean }[];
      models: { provider: string }[];
    };
    return route.fulfill({
      response,
      json: {
        ...body,
        providers: body.providers.map((entry) =>
          entry.name === 'openrouter'
            ? { ...entry, configured: true, hasKey: true, connected: true }
            : entry,
        ),
        models: [
          ...body.models.filter((row) => row.provider !== 'openrouter'),
          ...openRouterProviderModels(),
        ],
      },
    });
  });
}
