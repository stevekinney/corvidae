/** The sidebar's groups: every component under the category its package manifest gives it. */
import { loadPackageManifestForDocumentation } from './component-documentation.ts';
import { COMPONENT_SOURCES } from './component-sources.ts';
import type { ComponentCategory } from './native-document-data.ts';

/** Reading order: what people reach for first, then what frames it. */
const CATEGORY_ORDER = [
  'action',
  'form',
  'data-display',
  'feedback',
  'navigation',
  'overlay',
  'layout',
  'typography',
  'domain',
];

/** "Data Display" as "Data display": the manifests title-case, and interface labels do not. */
function sentenceCase(label: string): string {
  return label.charAt(0) + label.slice(1).toLowerCase();
}

/**
 * Group `names` by category, in reading order, keeping their order inside each group. A category
 * the order does not list comes last, so a new one is shown rather than dropped.
 */
export async function groupComponentsByCategory(
  names: readonly string[],
): Promise<ComponentCategory[]> {
  const manifests = await Promise.all(
    COMPONENT_SOURCES.map((source) => loadPackageManifestForDocumentation(source)),
  );
  const categoryByName = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const manifest of manifests) {
    for (const { id, category } of manifest.components) categoryByName.set(id, category);
    for (const [id, { label }] of Object.entries(manifest.categories)) {
      labels.set(id, sentenceCase(label));
    }
  }
  const groups = new Map<string, string[]>();
  for (const name of names) {
    // A component a developer has just added has no manifest entry until the metadata task runs.
    const category = categoryByName.get(name) ?? 'Other';
    groups.set(category, [...(groups.get(category) ?? []), name]);
  }
  const rank = (category: string): number => {
    const index = CATEGORY_ORDER.indexOf(category);
    return index === -1 ? CATEGORY_ORDER.length : index;
  };
  return [...groups]
    .toSorted(([left], [right]) => rank(left) - rank(right))
    .map(([category, components]) => ({ label: labels.get(category) ?? category, components }));
}
