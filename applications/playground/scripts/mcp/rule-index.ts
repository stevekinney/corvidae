/**
 * Loupe's rules as the repository pins them (`packages/component-tooling/src/loupe-rules.index.json`),
 * which the metadata check reads too: a rule ID is real when this index lists it. The Worker
 * bundles it, so the server states the Loupe version its answers are checked against.
 */

import loupeRulesIndex from '@lostgradient/component-tooling/loupe-rules.index.json';

/** The Loupe release the pinned index was built from. */
export const LOUPE_VERSION: string = loupeRulesIndex.loupeVersion;

const rulesById = new Map(loupeRulesIndex.rules.map((rule) => [rule.id, rule]));

/** The rule with this ID in the pinned index, or `undefined` when Loupe 0.11.0 has no such rule. */
export function loupeRule(id: string): { id: string; title: string } | undefined {
  return rulesById.get(id);
}
