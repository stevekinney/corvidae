/**
 * What the Cinder MCP server knows about settled decisions: the ledger the audit's flow keeps in
 * `components/ui.decisions.json`, in Loupe's schema, read through `@lostgradient/cinder`'s
 * `./decisions` export, and the mapping of each decision to the components it concerns. An agent
 * that asks about a component, or about a Loupe rule, learns what the owner already decided and
 * does not re-open it. It imports no Node or Bun API, so the Worker bundles it.
 *
 * Loupe owns the ledger's schema, and a decision is served as the file holds it. The ledger names
 * its subject in prose, so this repository keeps the mapping to component ids in
 * `decision-components.json`, apart from the ledger so the ledger stays the audit's file. A ledger
 * entry with no row, a row for an entry the ledger lacks, and a row for a component no package has
 * are all failures (`decisionMappingProblems`), at build time and in a test.
 */

import { z } from 'zod';

/** The kinds of decision Loupe's schema allows, which `list_decisions` filters by. */
export const DECISION_KINDS = ['owner', 'design', 'accepted-debt', 'reviewed'] as const;

const decisionSchema = z.looseObject({
  id: z.string().min(1),
  decision: z.string().min(1),
  // A string, so a kind a later Loupe adds does not stop the server.
  kind: z.string().min(1),
  source: z.string().min(1),
  decidedAt: z.string().min(1),
  subject: z.string().min(1),
  rules: z.array(z.string()).optional(),
  conditions: z.array(z.string()).optional(),
});

/** The ledger, as far as the server reads it; every other field of an entry passes through. */
export const decisionsLedgerSchema = z.object({
  version: z.literal(1),
  decisions: z.array(decisionSchema),
});

export type Decision = z.infer<typeof decisionSchema>;
export type DecisionsLedger = z.infer<typeof decisionsLedgerSchema>;

/** Each decision id, to the ids of the components it concerns (none for a cross-cutting one). */
export type DecisionComponents = Readonly<Record<string, readonly string[]>>;

/**
 * A decision as the tools serve it: every field the ledger holds, unchanged, except `meta`, which
 * is the project's own bookkeeping (the audit rows that pin it) and not part of the decision.
 */
export function describeDecision(decision: Decision): Record<string, unknown> {
  const { meta: _meta, ...served } = decision;
  return served;
}

/** The decisions the mapping and the ledger do not agree on, each as a message that names it. */
export function decisionMappingProblems(
  ledger: DecisionsLedger,
  mapping: DecisionComponents,
  componentIds: ReadonlySet<string>,
): string[] {
  const ids = new Set(ledger.decisions.map((decision) => decision.id));
  const problems: string[] = [];
  for (const id of ids) {
    if (!Object.hasOwn(mapping, id)) {
      problems.push(`the decision "${id}" has no row in decision-components.json`);
    }
  }
  for (const [id, components] of Object.entries(mapping)) {
    if (!ids.has(id)) {
      problems.push(`decision-components.json names "${id}", which the ledger does not hold`);
    }
    for (const component of components) {
      if (!componentIds.has(component)) {
        problems.push(`the row for "${id}" names "${component}", which is no component`);
      }
    }
  }
  return problems;
}

/** The parsed ledger with the lookups the tools need. */
export class DecisionKnowledge {
  readonly #decisions: readonly Decision[];
  readonly #mapping: DecisionComponents;

  constructor(ledger: unknown, mapping: DecisionComponents) {
    this.#decisions = decisionsLedgerSchema.parse(ledger).decisions;
    this.#mapping = mapping;
  }

  /** Every decision, in the ledger's order, of one kind when `kind` is given. */
  all(kind?: string): readonly Decision[] {
    return kind === undefined
      ? this.#decisions
      : this.#decisions.filter((decision) => decision.kind === kind);
  }

  /** The decisions that concern the component with this id, in the ledger's order. */
  forComponent(componentId: string): readonly Decision[] {
    return this.#decisions.filter((decision) =>
      this.componentsOf(decision.id).includes(componentId),
    );
  }

  /** The decisions whose `rules` name this Loupe rule, compared as Loupe compares: case-blind. */
  forRule(rule: string): readonly Decision[] {
    const wanted = rule.toLowerCase();
    return this.#decisions.filter((decision) =>
      (decision.rules ?? []).some((candidate) => candidate.toLowerCase() === wanted),
    );
  }

  /** The ids of the components a decision concerns: none when the mapping has no row for it. */
  componentsOf(decisionId: string): readonly string[] {
    return Object.hasOwn(this.#mapping, decisionId) ? this.#mapping[decisionId]! : [];
  }
}
