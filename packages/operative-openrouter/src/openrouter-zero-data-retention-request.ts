/**
 * What a zero-data-retention request may not carry. `zdr` filters only the model's inference
 * endpoints: a router, preset, search suffix, document parser or server tool can send the prompt
 * somewhere it does not reach. Where that is uncertain, the request is not sent.
 */

/**
 * The suffixes that only pick an endpoint or a catalog entry, from
 * https://openrouter.ai/docs/guides/routing/model-variants/overview. `:online` searches the web,
 * and a suffix that page does not list is refused.
 */
const SAFE_SUFFIXES = new Set(['free', 'nitro', 'floor', 'exacto', 'thinking', 'extended']);

/**
 * Routers outside the `openrouter/` namespace, from
 * https://openrouter.ai/docs/guides/routing/routers/overview, and the one alias the model list
 * prices as a router.
 */
const ROUTERS = new Set(['typesafe/jev-router', 'nvidia/switchyard', '~unbiased/pareto-latest']);

/**
 * Whether `model` may send the prompt beyond the zero-data-retention endpoints: a preset (`@`), a
 * router, a suffix not known to be safe, or an id with whitespace in it.
 */
export function refusesZeroDataRetentionModel(model: string): boolean {
  if (/[@\s]/.test(model)) return true;
  const [base = '', ...suffixes] = model.toLowerCase().split(':');
  return (
    base.startsWith('openrouter/') ||
    ROUTERS.has(base) ||
    !suffixes.every((suffix) => SAFE_SUFFIXES.has(suffix))
  );
}

// The content parts that go to the model as they are. A `file` part is parsed by a plugin, with
// OpenRouter's own Mistral key, when the model cannot read it, and `engine: 'native'` is not
// documented to fail instead: https://openrouter.ai/docs/guides/overview/multimodal/pdfs
const DIRECT_PARTS = new Set(['text', 'image_url', 'refusal']);

/** Whether any message has a content part that OpenRouter may parse outside the model. */
export function carriesParsedContent(messages: readonly object[]): boolean {
  return messages.some((message) => {
    const content = (message as { content?: unknown }).content;
    return (
      Array.isArray(content) &&
      content.some((part) => !DIRECT_PARTS.has((part as { type?: string }).type ?? ''))
    );
  });
}

/**
 * The first tool OpenRouter may run itself: it turns an exposed `web_search` into its own server
 * tool (https://openrouter.ai/docs/guides/routing/model-variants/online), and `openrouter:` names
 * its server tools.
 */
export function serverToolNameIn(tools: readonly object[]): string | undefined {
  return tools
    .map((tool) => (tool as { function?: { name?: unknown } }).function?.name)
    .find((name): name is string => {
      if (typeof name !== 'string') return false;
      const lower = name.toLowerCase();
      return lower.startsWith('web_search') || lower.startsWith('openrouter:');
    });
}
