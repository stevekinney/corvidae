/**
 * What the Cinder MCP server knows about components: the manifests of every package it answers
 * for, parsed once, with the search, lookup and comparison the three tools use. It imports no
 * Node or Bun API, so the Worker bundles it. The ranking is the one the retired stdio server
 * used, and this module is now its only copy.
 */

import { z } from 'zod';

const avoidWhenSchema = z.object({ reason: z.string(), alternative: z.string().optional() });

const accessibilitySchema = z.object({
  pattern: z.string().optional(),
  keyboard: z.array(z.object({ keys: z.string(), action: z.string() })).optional(),
  notes: z.array(z.string()).optional(),
});

/**
 * One claim on a Loupe rule, as the manifest states it. `handling` stays a string, so a handling
 * a later manifest adds does not stop the server. The claim's `test` is the repository's own
 * evidence and is never served.
 */
const ruleClaimSchema = z.object({
  id: z.string(),
  handling: z.string(),
  option: z.string().optional(),
  note: z.string(),
  test: z.string().optional(),
  /** When the claim holds, as `key: value` strings. Absent: always. */
  conditions: z.array(z.string()).optional(),
  /** For a departure: the settled decision or COR issue behind it. */
  decision: z.string().optional(),
});

/** A CSS variable a page is meant to set on a component, with what it does. */
const settableVariableSchema = z.object({ name: z.string(), description: z.string() });

const packageRuleClaimSchema = ruleClaimSchema.extend({ subject: z.string() });

const manifestComponentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  exportName: z.string().min(1),
  import: z.string().min(1),
  category: z.string(),
  status: z.string(),
  purpose: z.string(),
  tags: z.array(z.string()),
  useWhen: z.array(z.string()),
  avoidWhen: z.array(avoidWhenSchema),
  related: z.array(z.string()),
  hasExamples: z.boolean(),
  hasConstraints: z.boolean(),
  a11y: accessibilitySchema.optional(),
  rules: z.array(ruleClaimSchema).optional(),
  settableVariables: z.array(settableVariableSchema).optional(),
});

const manifestSchema = z.object({
  overlapFamilies: z.record(z.string(), z.array(z.string())),
  rules: z.array(packageRuleClaimSchema).optional(),
  components: z.array(manifestComponentSchema),
});

/** One package's knowledge: its npm name and its `./manifest` export. */
export type KnowledgeSource = {
  readonly name: string;
  readonly manifest: unknown;
};

type AvoidWhen = z.infer<typeof avoidWhenSchema>;
type Accessibility = z.infer<typeof accessibilitySchema>;
export type RuleClaim = z.infer<typeof ruleClaimSchema>;
type SettableVariable = z.infer<typeof settableVariableSchema>;

/** A claim on a rule and whose it is: a component's, or a package's own (a formatter, a token). */
export type RuleClaimOwner =
  | {
      readonly kind: 'component';
      readonly component: KnowledgeComponent;
      readonly claim: RuleClaim;
    }
  | {
      readonly kind: 'package';
      readonly package: string;
      readonly subject: string;
      readonly claim: RuleClaim;
    };

/** A component as the tools describe it. Every one names the package it belongs to. */
export type KnowledgeComponent = {
  package: string;
  importSpecifier: string;
  id: string;
  name: string;
  exportName: string;
  category: string;
  status: string;
  purpose: string;
  tags: string[];
  useWhen: string[];
  avoidWhen: AvoidWhen[];
  related: string[];
  overlapFamilies: string[];
  hasExamples: boolean;
  hasConstraints: boolean;
  accessibility?: Accessibility | undefined;
  /** The Loupe rules the component claims to satisfy. */
  rules?: RuleClaim[] | undefined;
  /** The CSS variables a page is meant to set on the component. */
  settableVariables?: SettableVariable[] | undefined;
};

export type SearchHit = KnowledgeComponent & {
  score: number;
  matched: string[];
};

export type SearchOptions = {
  /** Only components of this package, by its npm name. */
  readonly package?: string | undefined;
  readonly limit?: number | undefined;
};

/**
 * What an identifier names: one component, none, or several (a name or an export name that two
 * packages both use, which names neither).
 */
export type Resolution =
  | { readonly kind: 'found'; readonly component: KnowledgeComponent }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly KnowledgeComponent[] }
  | { readonly kind: 'unknown' };

export type Comparison = {
  readonly components: readonly KnowledgeComponent[];
  /** Each overlap family that holds two or more of the compared components, and which. */
  readonly sharedOverlapFamilies: Readonly<Record<string, readonly string[]>>;
};

const DEFAULT_SEARCH_LIMIT = 10;

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function tokenize(value: string): string[] {
  return normalize(value)
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0);
}

/** Whether `query` holds a word the search can match: one made of ASCII letters or digits. */
export function hasSearchableWord(query: string): boolean {
  return tokenize(query).length > 0;
}

function includesToken(value: string, token: string): boolean {
  return normalize(value).includes(token);
}

function levenshtein(left: string, right: string): number {
  const rows = Array.from({ length: left.length + 1 }, (_, index) => [index]);
  for (let column = 1; column <= right.length; column += 1) rows[0]![column] = column;
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      rows[row]![column] = Math.min(
        rows[row - 1]![column]! + 1,
        rows[row]![column - 1]! + 1,
        rows[row - 1]![column - 1]! + cost,
      );
    }
  }
  return rows[left.length]![right.length]!;
}

type Indexed = {
  readonly component: KnowledgeComponent;
  /** Every family of the component's own package, with its members. */
  readonly families: ReadonlyMap<string, readonly string[]>;
};

function scoreOverlap(family: string, members: readonly string[], token: string): number {
  if (family.includes(token)) return 35;
  return members.some((member) => member.includes(token)) ? 10 : 0;
}

function scoreComponent(entry: Indexed, query: string, tokens: readonly string[]): SearchHit {
  const { component, families } = entry;
  const matched = new Set<string>();
  let score = 0;
  const normalizedQuery = normalize(query);
  if (normalizedQuery === component.id || normalizedQuery === normalize(component.exportName)) {
    score += 10_000;
    matched.add('exact');
  }
  const fields: ReadonlyArray<readonly [string, number, readonly string[]]> = [
    ['id', 200, [component.id, component.name, component.exportName]],
    ['tags', 80, component.tags],
    ['category', 60, [component.category, component.status]],
    ['purpose', 40, [component.purpose]],
    ['useWhen', 30, component.useWhen],
    [
      'avoidWhen',
      25,
      component.avoidWhen.map((item) => `${item.reason} ${item.alternative ?? ''}`),
    ],
    ['related', 20, component.related],
  ];
  for (const token of tokens) {
    for (const [field, weight, values] of fields) {
      if (values.some((value) => includesToken(value, token))) {
        score += weight;
        matched.add(field);
      }
    }
    for (const [family, members] of families) {
      if (!members.includes(component.id)) continue;
      const overlap = scoreOverlap(family, members, token);
      score += overlap;
      if (overlap > 0) matched.add(`overlap:${family}`);
    }
  }
  return { ...component, score, matched: [...matched].toSorted() };
}

/** The parsed knowledge of every source, searched and looked up as one set. */
export class ComponentKnowledge {
  readonly packages: readonly string[];
  readonly components: readonly KnowledgeComponent[];
  readonly #entries: readonly Indexed[];
  readonly #byId: ReadonlyMap<string, Indexed>;
  readonly #packageClaims: readonly Extract<RuleClaimOwner, { kind: 'package' }>[];

  constructor(sources: readonly KnowledgeSource[]) {
    const entries: Indexed[] = [];
    const byId = new Map<string, Indexed>();
    const packageClaims: Extract<RuleClaimOwner, { kind: 'package' }>[] = [];
    for (const source of sources) {
      const manifest = manifestSchema.parse(source.manifest);
      for (const { subject, ...claim } of manifest.rules ?? []) {
        packageClaims.push({ kind: 'package', package: source.name, subject, claim });
      }
      const families = new Map(Object.entries(manifest.overlapFamilies));
      for (const item of manifest.components) {
        if (byId.has(item.id)) {
          throw new Error(`Component id "${item.id}" is in two packages, so it names neither.`);
        }
        const { a11y, import: importSpecifier, ...rest } = item;
        const component: KnowledgeComponent = {
          ...rest,
          package: source.name,
          importSpecifier,
          overlapFamilies: [...families]
            .filter(([, members]) => members.includes(item.id))
            .map(([family]) => family)
            .toSorted(),
          ...(a11y === undefined ? {} : { accessibility: a11y }),
        };
        const entry = { component, families };
        entries.push(entry);
        byId.set(item.id, entry);
      }
    }
    this.packages = sources.map(({ name }) => name);
    this.#entries = entries;
    this.#byId = byId;
    this.#packageClaims = packageClaims;
    this.components = entries.map((entry) => entry.component);
  }

  /**
   * Every claim on a Loupe rule, the components' first and then the packages' own, each in the
   * order the manifests list them. A rule nothing claims has none.
   */
  claimsOn(ruleId: string): RuleClaimOwner[] {
    return [
      ...this.components.flatMap((component) =>
        (component.rules ?? [])
          .filter((claim) => claim.id === ruleId)
          .map((claim): RuleClaimOwner => ({ kind: 'component', component, claim })),
      ),
      ...this.#packageClaims.filter((owner) => owner.claim.id === ruleId),
    ];
  }

  /** The components that best match `query`, best first. A query with no token matches nothing. */
  search(query: string, options: SearchOptions = {}): SearchHit[] {
    const tokens = tokenize(query);
    if (tokens.length === 0) return [];
    const limit = options.limit ?? DEFAULT_SEARCH_LIMIT;
    return this.#entries
      .filter(
        (entry) => options.package === undefined || entry.component.package === options.package,
      )
      .map((entry) => scoreComponent(entry, query, tokens))
      .filter((hit) => hit.score > 0)
      .toSorted((left, right) => right.score - left.score || left.id.localeCompare(right.id))
      .slice(0, limit);
  }

  /**
   * The component an identifier names. An id names one (the constructor refuses two packages that
   * share one); a name or an export name does only when exactly one component has it.
   */
  resolve(identifier: string): Resolution {
    const normalized = normalize(identifier);
    const exact = this.#byId.get(normalized);
    if (exact !== undefined) return { kind: 'found', component: exact.component };
    const candidates = this.components.filter(
      (component) =>
        normalize(component.exportName) === normalized || normalize(component.name) === normalized,
    );
    if (candidates.length === 0) return { kind: 'unknown' };
    const [only, ...others] = candidates;
    return others.length === 0
      ? { kind: 'found', component: only! }
      : { kind: 'ambiguous', candidates };
  }

  /** Ids that resemble `identifier`, closest first, for a caller that named an unknown one. */
  suggest(identifier: string, limit = 5): string[] {
    const normalized = normalize(identifier);
    return this.components
      .map((component) => ({
        id: component.id,
        distance: levenshtein(normalized, component.id),
        substring:
          component.id.includes(normalized) || normalize(component.name).includes(normalized),
      }))
      .toSorted(
        (left, right) =>
          Number(right.substring) - Number(left.substring) ||
          left.distance - right.distance ||
          left.id.localeCompare(right.id),
      )
      .slice(0, limit)
      .map((candidate) => candidate.id);
  }

  /** The components side by side, with the overlap families that hold more than one of them. */
  compare(components: readonly KnowledgeComponent[]): Comparison {
    const chosen = new Set(components.map((component) => component.id));
    const shared: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
    for (const component of components) {
      for (const family of component.overlapFamilies) {
        const members = this.#byId.get(component.id)?.families.get(family) ?? [];
        const selected = members.filter((member) => chosen.has(member));
        if (selected.length > 1) shared[family] = selected;
      }
    }
    return { components, sharedOverlapFamilies: { ...shared } };
  }
}
