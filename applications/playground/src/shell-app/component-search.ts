/**
 * Pure helpers behind the Playground's "Search components" palette.
 *
 * The palette lists the sidebar's own inventory (`sidebarComponents`), so it
 * never keeps a second list of components. Ranking and the navigation seam
 * live here, away from Svelte, so each is testable from `bun:test` without
 * compiling a component. The shortcut lives in `component-search-shortcut.ts`,
 * which the landing entry bundles on its own.
 */

import { catalogComponentHref, catalogComponentLabel, catalogEntry } from './component-catalog.ts';
import { componentLabel } from './humanize.ts';

/** Text the palette shows when no component matches the query. */
export const COMPONENT_SEARCH_EMPTY_TEXT = 'No matching components.';

export type ComponentSearchResult = {
  /** The kebab-case component name the sidebar routes by. */
  name: string;
  /** The label the sidebar shows for this component. */
  label: string;
  /** The canonical documentation URL for this component. */
  href: string;
};

const EXACT = 0;
const PREFIX = 1;
const SUBSTRING = 2;

function matchTier(name: string, label: string, query: string): number | undefined {
  if (query === '') return SUBSTRING;
  const forms = [name, name.replaceAll('-', ' '), label.toLowerCase()];
  if (forms.includes(query)) return EXACT;
  if (forms.some((form) => form.startsWith(query))) return PREFIX;
  if (forms.some((form) => form.includes(query))) return SUBSTRING;
  return undefined;
}

const TASK_PHRASE = 3;
const TASK_TERMS = 4;
const DESCRIPTION_TERMS = 5;
const QUERY_FILLER = new Set(['a', 'an', 'and', 'for', 'how', 'in', 'of', 'the', 'to', 'with']);

function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/gu) ?? [];
}

function containsTerms(text: string, terms: readonly string[]): boolean {
  const indexed = new Set(words(text));
  return terms.every((word) => indexed.has(word) || indexed.has(word + 's'));
}

/** Exact names win, followed by partial names, task phrases, and descriptive matches. */
export function rankComponents(
  components: readonly string[],
  query: string,
): ComponentSearchResult[] {
  const normalizedQuery = query.trim().toLowerCase();
  const terms = words(normalizedQuery).filter((word) => !QUERY_FILLER.has(word));
  const phrase = words(normalizedQuery).join(' ');
  const ranked: Array<ComponentSearchResult & { tier: number }> = [];
  for (const name of new Set(components)) {
    const entry = catalogEntry(name);
    const label =
      entry === undefined ? componentLabel(name) : catalogComponentLabel(entry.component);
    let tier = matchTier(name, label, normalizedQuery);
    if (tier === undefined && entry !== undefined && terms.length > 0) {
      const tasks = entry.component.tasks ?? [];
      if (tasks.some((task) => task === phrase || (terms.length > 1 && task.includes(phrase)))) {
        tier = TASK_PHRASE;
      } else if (terms.length > 1 && tasks.some((task) => containsTerms(task, terms))) {
        tier = TASK_TERMS;
      } else if (
        terms.length > 1 &&
        containsTerms(`${entry.family.title} ${entry.component.description}`, terms)
      ) {
        tier = DESCRIPTION_TERMS;
      }
    }
    if (tier === undefined) continue;
    ranked.push({ name, label, href: catalogComponentHref(name), tier });
  }
  ranked.sort(
    (left, right) =>
      left.tier - right.tier ||
      left.label.localeCompare(right.label, 'en') ||
      left.name.localeCompare(right.name, 'en'),
  );
  return ranked.map(({ name, label, href }) => ({ name, label, href }));
}
