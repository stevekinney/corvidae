/**
 * The tools of the Cinder MCP server, defined as catalog operations so the MCP mount serves
 * them: `search_components`, `get_component` and `compare_components` for components,
 * `get_guidance` for how to compose an interface, and `find_tokens` for which token to use. Their
 * names, input schemas and output schemas are a public wire contract.
 *
 * An output schema names the fields a result carries and closes none of its objects, so a later
 * change can add a field without breaking a client that validates against today's schema. Each
 * result is projected onto its named fields (`describeComponent`), so the schema being open never
 * lets an internal field of the ranking or the manifest out.
 */

import { defineOperation } from '@lostgradient/backchannel';
import { z } from 'zod';

import {
  hasSearchableWord,
  type ComponentKnowledge,
  type KnowledgeComponent,
  type RuleClaim,
} from './component-knowledge.ts';
import { CINDER_PACKAGE_NAME, PACKAGE_NAMES } from './component-packages.ts';
import { DECISION_KINDS, describeDecision, type DecisionKnowledge } from './decision-knowledge.ts';
import type { GuidanceSummary, GuidanceTopic } from './guidance-asset.ts';
import { constraintsSchema, exampleSchema, type KnowledgeAsset } from './knowledge-asset.ts';
import { LOUPE_VERSION, loupeRule } from './rule-index.ts';
import { hasTokenWord, type TokenKnowledge } from './token-knowledge.ts';

/** What the operations read: the parsed manifests, and one component's detail on demand. */
export type KnowledgeHost = {
  readonly knowledge: ComponentKnowledge;
  /** What the owner and the audit's adjudication already settled, and which components it concerns. */
  readonly decisions: DecisionKnowledge;
  readonly readAsset: (
    component: KnowledgeComponent,
    signal: AbortSignal | undefined,
  ) => Promise<KnowledgeAsset>;
  /** The guidance topics, each with its summary. */
  readonly guidanceIndex: (signal: AbortSignal | undefined) => Promise<readonly GuidanceSummary[]>;
  /** One topic the index named. */
  readonly guidanceTopic: (
    topic: string,
    signal: AbortSignal | undefined,
  ) => Promise<GuidanceTopic>;
  /** Every token, with its values in the light and dark themes. */
  readonly tokens: (signal: AbortSignal | undefined) => Promise<TokenKnowledge>;
  /** Each package's latest npm version when the knowledge was written, or `null`. */
  readonly publishedVersions: (
    signal: AbortSignal | undefined,
  ) => Promise<ReadonlyMap<string, string | null>>;
};

/** The most results one search returns. */
export const MAXIMUM_SEARCH_LIMIT = 50;
/** The most components one comparison takes. */
const MAXIMUM_COMPARED_COMPONENTS = 12;
/** The longest identifier or query a call may carry. */
const MAXIMUM_TEXT_LENGTH = 200;

const text = z.string().min(1).max(MAXIMUM_TEXT_LENGTH);

const componentSchema = z.looseObject({
  package: z.string().describe('The npm package the component belongs to.'),
  publishedVersion: z
    .string()
    .nullable()
    .describe(
      "The package's latest version on npm when this server was built, or null when it is unpublished or the registry could not be reached. The answers describe the main branch, which may be newer.",
    ),
  importSpecifier: z.string().describe('The module specifier to import the component from.'),
  id: z
    .string()
    .describe('The component identifier, which get_component and compare_components take.'),
  name: z.string(),
  exportName: z.string().describe('The name the module exports the component under.'),
  category: z.string(),
  status: z.string().describe('How stable the component is.'),
  purpose: z.string().describe('What the component is for.'),
  tags: z.array(z.string()),
  useWhen: z.array(z.string()).describe('Situations the component fits.'),
  avoidWhen: z
    .array(
      z.looseObject({
        reason: z.string().describe('The situation the component does not fit.'),
        alternative: z.string().optional().describe('The component to use instead.'),
      }),
    )
    .describe('Situations the component does not fit.'),
  related: z.array(z.string()),
  overlapFamilies: z
    .array(z.string())
    .describe('Groups of components that do similar jobs, so a choice between them needs care.'),
  accessibility: z
    .looseObject({
      pattern: z.string().optional(),
      keyboard: z.array(z.looseObject({ keys: z.string(), action: z.string() })).optional(),
      notes: z.array(z.string()).optional(),
    })
    .optional()
    .describe(
      'The accessibility pattern, keyboard interaction and notes, where the component has them.',
    ),
});

/**
 * A component as a result describes it: the fields of `componentSchema` and no others, with the
 * published version of its package. A component's ranking and manifest flags stay inside.
 */
function describeComponent(
  component: KnowledgeComponent,
  versions: ReadonlyMap<string, string | null>,
): z.infer<typeof componentSchema> {
  return {
    package: component.package,
    publishedVersion: versions.get(component.package) ?? null,
    importSpecifier: component.importSpecifier,
    id: component.id,
    name: component.name,
    exportName: component.exportName,
    category: component.category,
    status: component.status,
    purpose: component.purpose,
    tags: component.tags,
    useWhen: component.useWhen,
    avoidWhen: component.avoidWhen,
    related: component.related,
    overlapFamilies: component.overlapFamilies,
    ...(component.accessibility === undefined ? {} : { accessibility: component.accessibility }),
  };
}

/** What every tool of this server shares: a public, read-only operation the MCP mount serves. */
const common = {
  mcpExposable: true,
  destructive: false,
  behavior: { kind: 'read' },
  access: { kind: 'public' },
  transports: { http: false, jsonRpcHttp: false, jsonRpcWebSocket: false, jsonRpcStdio: false },
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
} as const;

/** One line of at most `limit` characters: a remediation allows no more. */
function oneLine(value: string, limit = 500): string {
  const flat = value.replace(/\p{Cc}+/gu, ' ');
  const characters = Array.from(flat);
  return characters.length <= limit ? flat : `${characters.slice(0, limit - 1).join('')}…`;
}

function listCandidates(candidates: readonly KnowledgeComponent[]): string {
  return candidates.map((candidate) => `${candidate.id} (${candidate.package})`).join(', ');
}

const searchInput = z.object({
  query: text.describe(
    'Words that describe the job, such as "dialog with a form", or a component name.',
  ),
  package: z
    .enum(PACKAGE_NAMES)
    .optional()
    .describe('Only search this package. Omit it to search every package.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAXIMUM_SEARCH_LIMIT)
    .optional()
    .describe('The most results to return. Defaults to 10.'),
});

const searchOutput = z.looseObject({
  results: z.array(componentSchema).describe('The best match first.'),
});

const searchComponents = defineOperation<typeof searchInput, typeof searchOutput, KnowledgeHost>({
  ...common,
  name: 'cinder.components.search',
  summary: 'Search Cinder components',
  description:
    'Search the components of Cinder core, Chat, Editor and Terminal by what they are for. Each result names its package, import specifier and published version.',
  inputSchema: searchInput,
  outputSchema: searchOutput,
  producibleFaults: ['Unprocessable'],
  invoke: async ({ input, host, signal }) => {
    if (!hasSearchableWord(input.query)) {
      throw {
        code: 'Unprocessable',
        message: 'The query holds no word to search for.',
        data: { reason: 'query has no letter or digit' },
        remediation: 'Search with words such as "dialog", or a component name such as "button".',
      };
    }
    const hits = host.knowledge.search(input.query, {
      package: input.package,
      limit: input.limit,
    });
    const versions = await host.publishedVersions(signal);
    return { results: hits.map((hit) => describeComponent(hit, versions)) };
  },
});

const getInput = z.object({
  id: text.describe(
    'A component identifier from a search result, such as "button". A component name or export name works when only one component has it.',
  ),
});

/** What a claim says on the wire: the rule, how Cinder answers it, and the note. Never its test. */
const ruleClaimOutputSchema = z.looseObject({
  id: z.string().describe('The Loupe rule, such as UI-279.'),
  handling: z
    .string()
    .describe(
      'How Cinder answers the rule: "default" (with no input), "option" (through the named option), "caller" (the page must) or "departs" (Cinder departs from the rule on purpose, by a settled decision). A new value may follow.',
    ),
  option: z.string().optional().describe('The prop or part that satisfies the rule, for "option".'),
  note: z.string().describe('What Cinder does, or what the page must do.'),
  conditions: z
    .array(z.string())
    .optional()
    .describe(
      'When the claim holds, as "key: value" strings: "pointer: coarse", "hover: none", "theme: dark", "width: ..." or "sheet: docked". Absent when it holds always.',
    ),
  decision: z
    .string()
    .optional()
    .describe(
      'For "departs": the id of the settled decision in ui.decisions.json, or the COR issue, behind the departure.',
    ),
});

/**
 * A settled decision as the ledger holds it, unchanged: what was decided, by what kind of
 * decision, on what source and when, and when it holds. Every other field of the entry, such as
 * `meta`, `where` and `decidedBy`, passes through unchanged, and a new field of Loupe's schema may
 * follow.
 */
const decisionOutputSchema = z.looseObject({
  id: z.string().describe('The decision identifier, stable across releases.'),
  decision: z.string().describe('What was decided.'),
  kind: z
    .string()
    .describe(
      `Who or what settled it: ${DECISION_KINDS.map((kind) => `"${kind}"`).join(', ')} today. A new value may follow.`,
    ),
  source: z.string().describe('Where the decision is recorded, such as an issue or a test.'),
  decidedAt: z.string().describe('The date it was settled, YYYY-MM-DD.'),
  subject: z.string().describe('What the decision is about, in words.'),
  conditions: z
    .array(z.string())
    .optional()
    .describe('When the decision holds. Absent when it holds always.'),
  rules: z
    .array(z.string())
    .optional()
    .describe('The Loupe rules the decision settles, when it settles any.'),
});

const decisionsSettled =
  'Settled decisions: the owner or the audit already decided these, so do not re-open them or report them as defects.';

function describeClaim(claim: RuleClaim): z.infer<typeof ruleClaimOutputSchema> {
  return {
    id: claim.id,
    handling: claim.handling,
    ...(claim.option === undefined ? {} : { option: claim.option }),
    note: claim.note,
    ...(claim.conditions === undefined ? {} : { conditions: claim.conditions }),
    ...(claim.decision === undefined ? {} : { decision: claim.decision }),
  };
}

const getOutput = componentSchema.extend({
  rules: z
    .array(ruleClaimOutputSchema)
    .describe(
      'The Loupe rules this component claims to satisfy, and how. Empty when it makes no claim, which says nothing either way.',
    ),
  decisions: z
    .array(decisionOutputSchema)
    .describe(`${decisionsSettled} Empty when none concerns this component.`),
  props: z.record(z.string(), z.unknown()).describe("The component's props as a JSON Schema."),
  variables: z.array(z.string()).describe('The CSS custom properties that restyle the component.'),
  tokensRead: z
    .array(z.string())
    .describe(
      'The design tokens the component\'s stylesheets read with var(), including through the shared stylesheets it imports, such as the input frame. Changing one of these tokens changes this component: find_tokens lists every component that reads a token in "readBy".',
    ),
  settableVariables: z
    .array(
      z.looseObject({
        name: z
          .string()
          .describe('The CSS custom property, such as --cinder-data-list-inline-inset.'),
        description: z
          .string()
          .describe('What the component does with it, and what setting it changes.'),
      }),
    )
    .describe(
      'The CSS custom properties a page is meant to set on the component, each with what it does. Empty when the component lists none, which says nothing either way: `variables` still lists what its stylesheet declares.',
    ),
  examples: z
    .array(exampleSchema)
    .optional()
    .describe('Worked examples with their source code, where the component has them.'),
  constraints: constraintsSchema
    .optional()
    .describe('Rules the component enforces across its props, where it has them.'),
});

const getComponent = defineOperation<typeof getInput, typeof getOutput, KnowledgeHost>({
  ...common,
  name: 'cinder.components.get',
  summary: 'Get a Cinder component',
  description:
    'Read how to use one component: its purpose, when to use it and when not, its props schema, its CSS variables, its examples, its constraints and its accessibility notes.',
  inputSchema: getInput,
  outputSchema: getOutput,
  producibleFaults: ['NotFound', 'Unprocessable'],
  invoke: async ({ input, host, signal }) => {
    const resolution = host.knowledge.resolve(input.id);
    if (resolution.kind === 'unknown') {
      throw {
        code: 'NotFound',
        message: `Unknown component "${input.id}".`,
        data: { resource: 'component', identifier: input.id },
        remediation: oneLine(
          `Did you mean ${host.knowledge.suggest(input.id).join(', ')}? Search with search_components to find the identifier.`,
        ),
      };
    }
    if (resolution.kind === 'ambiguous') {
      throw {
        code: 'Unprocessable',
        message: `"${input.id}" names more than one component: ${listCandidates(resolution.candidates)}.`,
        data: { reason: 'ambiguous identifier' },
        remediation: oneLine(
          `Call get_component again with the id of one of them: ${listCandidates(resolution.candidates)}.`,
        ),
      };
    }
    const { component } = resolution;
    const [asset, versions] = await Promise.all([
      host.readAsset(component, signal),
      host.publishedVersions(signal),
    ]);
    return {
      ...describeComponent(component, versions),
      rules: (component.rules ?? []).map(describeClaim),
      decisions: host.decisions.forComponent(component.id).map(describeDecision),
      props: asset.props,
      variables: asset.variables,
      tokensRead: asset.tokensRead,
      settableVariables: (component.settableVariables ?? []).map(({ name, description }) => ({
        name,
        description,
      })),
      ...(asset.examples === undefined ? {} : { examples: asset.examples }),
      ...(asset.constraints === undefined ? {} : { constraints: asset.constraints }),
    };
  },
});

const compareInput = z.object({
  ids: z
    .array(text)
    .min(2)
    .max(MAXIMUM_COMPARED_COMPONENTS)
    .describe('Identifiers of the components to compare, from a search result.'),
});

const compareOutput = z.looseObject({
  components: z.array(componentSchema),
  sharedOverlapFamilies: z
    .record(z.string(), z.array(z.string()))
    .describe('Each overlap family that holds more than one of the compared components.'),
});

const compareComponents = defineOperation<typeof compareInput, typeof compareOutput, KnowledgeHost>(
  {
    ...common,
    name: 'cinder.components.compare',
    summary: 'Compare Cinder components',
    description:
      'Compare two or more components that could do the same job, by when each fits and when it does not.',
    inputSchema: compareInput,
    outputSchema: compareOutput,
    producibleFaults: ['NotFound', 'Unprocessable'],
    invoke: async ({ input, host, signal }) => {
      const unknown: string[] = [];
      const ambiguous: Array<{
        identifier: string;
        candidates: readonly KnowledgeComponent[];
      }> = [];
      const found: KnowledgeComponent[] = [];
      for (const requested of input.ids) {
        const resolution = host.knowledge.resolve(requested);
        if (resolution.kind === 'found') found.push(resolution.component);
        else if (resolution.kind === 'unknown') unknown.push(requested);
        else ambiguous.push({ identifier: requested, candidates: resolution.candidates });
      }
      const ambiguousAdvice = ambiguous.map(
        ({ identifier, candidates }) => `"${identifier}" names ${listCandidates(candidates)}.`,
      );
      if (unknown.length > 0) {
        throw {
          code: 'NotFound',
          message: `Unknown ${unknown.length === 1 ? 'component' : 'components'} ${unknown.map((requested) => `"${requested}"`).join(', ')}.`,
          // `identifier` stays one identifier, the first unknown; `identifiers` lists them all.
          data: { resource: 'component', identifier: unknown[0], identifiers: unknown },
          remediation: oneLine(
            [
              ...unknown.map(
                (requested) =>
                  `For "${requested}" try ${host.knowledge.suggest(requested, 3).join(', ')}.`,
              ),
              ...ambiguousAdvice,
            ].join(' '),
          ),
        };
      }
      if (ambiguous.length > 0) {
        throw {
          code: 'Unprocessable',
          message: `${ambiguous.length === 1 ? 'An identifier names' : 'Identifiers name'} more than one component: ${ambiguous.map(({ identifier }) => `"${identifier}"`).join(', ')}.`,
          data: { reason: 'ambiguous identifier' },
          remediation: oneLine(`Use the id of one of them. ${ambiguousAdvice.join(' ')}`),
        };
      }
      const components = [...new Map(found.map((component) => [component.id, component])).values()];
      if (components.length < 2) {
        throw {
          code: 'Unprocessable',
          message: 'Comparing needs two different components.',
          data: { reason: 'the identifiers name one component' },
          remediation: 'Give the identifiers of two or more different components.',
        };
      }
      const { sharedOverlapFamilies } = host.knowledge.compare(components);
      const versions = await host.publishedVersions(signal);
      return {
        components: components.map((component) => describeComponent(component, versions)),
        sharedOverlapFamilies: Object.fromEntries(
          Object.entries(sharedOverlapFamilies).map(([family, members]) => [family, [...members]]),
        ),
      };
    },
  },
);

/** The most tokens one search returns. */
export const MAXIMUM_TOKEN_LIMIT = 50;

/** The package a guidance or token answer describes, with its published version. */
function describeCinderPackage(versions: ReadonlyMap<string, string | null>) {
  return {
    package: CINDER_PACKAGE_NAME,
    publishedVersion: versions.get(CINDER_PACKAGE_NAME) ?? null,
  };
}

const packageVersionFields = {
  package: z.string().describe('The npm package the answer describes, which ships it.'),
  publishedVersion: z
    .string()
    .nullable()
    .describe(
      "The package's latest version on npm when this server was built, or null when it is unpublished or the registry could not be reached. The answers describe the main branch, which may be newer.",
    ),
};

const componentReferenceSchema = z.looseObject({
  id: z.string().describe('The component identifier, which get_component takes.'),
  name: z.string(),
  exportName: z.string().describe('The name the module exports the component under.'),
  package: z.string().describe('The npm package the component belongs to.'),
  importSpecifier: z.string().describe('The module specifier to import the component from.'),
});

function referenceComponents(
  ids: readonly string[],
  host: KnowledgeHost,
): z.infer<typeof componentReferenceSchema>[] {
  return ids.flatMap((id) => {
    const resolution = host.knowledge.resolve(id);
    if (resolution.kind !== 'found') return [];
    const { component } = resolution;
    return [
      {
        id: component.id,
        name: component.name,
        exportName: component.exportName,
        package: component.package,
        importSpecifier: component.importSpecifier,
      },
    ];
  });
}

const guidanceInput = z.object({
  topic: text
    .optional()
    .describe('A topic from the list this tool returns when it is called with no topic.'),
});

const guidanceOutput = z.looseObject({
  ...packageVersionFields,
  topics: z
    .array(z.looseObject({ topic: z.string(), summary: z.string() }))
    .optional()
    .describe('Every topic with a one-line summary. Present when no topic was asked for.'),
  topic: z.string().optional().describe('The topic asked for.'),
  summary: z.string().optional().describe('One line saying what the topic covers.'),
  sections: z
    .array(z.string())
    .optional()
    .describe("The headings of the authored sections the text is taken from, in the text's order."),
  text: z
    .string()
    .optional()
    .describe("Cinder's own authored guidance for the topic, as Markdown an agent can act on."),
  components: z
    .array(componentReferenceSchema)
    .optional()
    .describe('The Cinder components the text names, by identifier.'),
  archetypes: z
    .array(
      z.looseObject({
        name: z.string(),
        purpose: z.string().describe('What the page is for.'),
        components: z.array(componentReferenceSchema).describe('The components the page composes.'),
        focalElement: z
          .string()
          .optional()
          .describe('What the page leads with, where the authored guidance says.'),
      }),
    )
    .optional()
    .describe('For the page-archetypes topic: each archetype and the components it composes.'),
});

function listed(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(', ');
}

const getGuidance = defineOperation<typeof guidanceInput, typeof guidanceOutput, KnowledgeHost>({
  ...common,
  name: 'cinder.guidance.get',
  summary: 'Get Cinder composition guidance',
  description:
    "Read Cinder's own authored guidance on how to compose an interface: composition, content, forms, overlays, states, theming, imports and page archetypes. Call it with no topic to list the topics, then with one topic for its text and the components the text names.",
  inputSchema: guidanceInput,
  outputSchema: guidanceOutput,
  producibleFaults: ['NotFound'],
  invoke: async ({ input, host, signal }) => {
    const [index, versions] = await Promise.all([
      host.guidanceIndex(signal),
      host.publishedVersions(signal),
    ]);
    const described = describeCinderPackage(versions);
    if (input.topic === undefined) return { ...described, topics: [...index] };
    const requested = input.topic.trim().toLowerCase();
    const known = index.find((entry) => entry.topic === requested);
    if (known === undefined) {
      const valid = index.map((entry) => entry.topic);
      throw {
        code: 'NotFound',
        message: `Unknown guidance topic "${input.topic}". The topics are ${listed(valid)}.`,
        data: {
          resource: 'guidance topic',
          identifier: input.topic,
          identifiers: [input.topic],
          validTopics: valid,
        },
        remediation: oneLine(`Call get_guidance with one of ${listed(valid)}, or with no topic.`),
      };
    }
    const topic = await host.guidanceTopic(known.topic, signal);
    return {
      ...described,
      topic: topic.topic,
      summary: topic.summary,
      sections: topic.sections,
      text: topic.text,
      components: referenceComponents(topic.components, host),
      ...(topic.archetypes === undefined
        ? {}
        : {
            archetypes: topic.archetypes.map((archetype) => ({
              name: archetype.name,
              purpose: archetype.purpose,
              components: referenceComponents(archetype.components, host),
              ...(archetype.focalElement === undefined
                ? {}
                : { focalElement: archetype.focalElement }),
            })),
          }),
    };
  },
});

const tokensInput = z.object({
  query: text.describe(
    'Words that describe the token, such as "muted text" or "focus ring", or a custom property name such as "--cinder-accent-text".',
  ),
  namespace: text
    .optional()
    .describe(
      'Only tokens in this namespace: the first part of the token path, such as "surface" or "space".',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAXIMUM_TOKEN_LIMIT)
    .optional()
    .describe('The most tokens to return. Defaults to 10.'),
});

const tokensOutput = z.looseObject({
  ...packageVersionFields,
  tokens: z
    .array(
      z.looseObject({
        name: z.string().describe('The CSS custom property, such as --cinder-accent-text.'),
        namespace: z.string().describe('The first part of the token path.'),
        category: z.string().nullable(),
        component: z.string().nullable().describe('The component that owns a component token.'),
        description: z.string(),
        light: z.string().nullable().describe('The value in the light theme, as written.'),
        dark: z.string().nullable().describe('The value in the dark theme, as written.'),
        resolved: z
          .looseObject({
            light: z.string().nullable(),
            dark: z.string().nullable(),
          })
          .describe(
            'The light and dark values with var() chains followed to a final value and rem converted to px at a 16px root, so --cinder-text-xs reads 12px.',
          ),
        readBy: z
          .array(z.string())
          .describe(
            'The ids of the components whose stylesheets read the token with var(), directly or through a shared stylesheet they import. Every one of them changes when the token does.',
          ),
      }),
    )
    .describe('The best match first.'),
  total: z.number().int().describe('How many tokens matched, before the limit cut the list.'),
});

const findTokens = defineOperation<typeof tokensInput, typeof tokensOutput, KnowledgeHost>({
  ...common,
  name: 'cinder.tokens.find',
  summary: 'Find Cinder design tokens',
  description:
    'Find the design token for a job, such as the muted text color or the focus ring: each result gives its CSS variable, its light and dark values and what it is for. A query with no match is an empty list.',
  inputSchema: tokensInput,
  outputSchema: tokensOutput,
  producibleFaults: ['NotFound', 'Unprocessable'],
  invoke: async ({ input, host, signal }) => {
    if (!hasTokenWord(input.query)) {
      throw {
        code: 'Unprocessable',
        message: 'The query holds no word to search for.',
        data: { reason: 'query has no letter or digit' },
        remediation: 'Search with words such as "muted text", or a token name such as "space-4".',
      };
    }
    const [tokens, versions] = await Promise.all([
      host.tokens(signal),
      host.publishedVersions(signal),
    ]);
    if (input.namespace !== undefined && !tokens.hasNamespace(input.namespace)) {
      throw {
        code: 'NotFound',
        message: `Unknown token namespace "${input.namespace}". The namespaces are ${listed(tokens.namespaces)}.`,
        data: {
          resource: 'token namespace',
          identifier: input.namespace,
          identifiers: [input.namespace],
          validNamespaces: tokens.namespaces,
        },
        remediation: 'Call find_tokens again with a namespace from data.validNamespaces.',
      };
    }
    const found = tokens.search(input.query, { namespace: input.namespace, limit: input.limit });
    return {
      ...describeCinderPackage(versions),
      tokens: found.tokens.map((token) => ({ ...token })),
      total: found.total,
    };
  },
});

const ruleInput = z.object({
  id: text.describe('A Loupe rule ID, such as "UI-279", from a Loupe finding.'),
});

const ruleOutput = z.looseObject({
  id: z.string().describe('The rule, upper-cased.'),
  title: z.string().describe("The rule's title in the Loupe release this server checks against."),
  loupeVersion: z.string().describe('The Loupe release whose rule index IDs are checked against.'),
  claimed: z.boolean().describe('Whether any component or package of Cinder claims the rule.'),
  claims: z
    .array(
      z.looseObject({
        kind: z.string().describe('"component" or "package".'),
        component: componentReferenceSchema
          .optional()
          .describe('For a component claim: the component that makes it.'),
        subject: z
          .string()
          .optional()
          .describe('For a package claim: the export or token the claim is about.'),
        package: z.string().describe('The npm package the claim is made in.'),
        publishedVersion: packageVersionFields.publishedVersion,
        handling: z
          .string()
          .describe(
            '"default" (with no input), "option" (through the named option), "caller" (the page must) or "departs" (Cinder departs from the rule on purpose). A new value may follow.',
          ),
        option: z.string().optional().describe('For "option": the prop or part.'),
        note: z.string().describe('What Cinder does, or what the page must do.'),
        conditions: z
          .array(z.string())
          .optional()
          .describe(
            'When the claim holds, as "key: value" strings: "pointer: coarse", "hover: none", "theme: dark", "width: ..." or "sheet: docked". Absent when it holds always.',
          ),
        decision: z
          .string()
          .optional()
          .describe('For "departs": the settled decision or COR issue behind the departure.'),
      }),
    )
    .describe('Every claim on the rule. Empty when nothing claims it.'),
  decisions: z
    .array(decisionOutputSchema)
    .describe(`${decisionsSettled} The ones whose rules include this rule. Empty when none does.`),
  message: z
    .string()
    .optional()
    .describe('When nothing claims the rule: that Cinder makes no claim, which says nothing more.'),
});

const getRuleGuidance = defineOperation<typeof ruleInput, typeof ruleOutput, KnowledgeHost>({
  ...common,
  name: 'cinder.rules.get',
  summary: 'Get how Cinder answers a Loupe rule',
  description:
    'Ask whether Cinder already handles a Loupe rule (UI-NNN): every component or package that claims it, with how it does (by default, through a named option, or by leaving it to the page) and a note. A rule no one claims is a successful result saying Cinder makes no claim.',
  inputSchema: ruleInput,
  outputSchema: ruleOutput,
  producibleFaults: ['NotFound'],
  invoke: async ({ input, host, signal }) => {
    const id = input.id.trim().toUpperCase();
    const rule = loupeRule(id);
    if (rule === undefined) {
      throw {
        code: 'NotFound',
        message: `"${input.id}" is not a rule in the Loupe ${LOUPE_VERSION} index.`,
        data: { resource: 'rule', identifier: input.id, identifiers: [input.id] },
        remediation: 'Use a rule ID from a Loupe finding, such as "UI-279".',
      };
    }
    const versions = await host.publishedVersions(signal);
    const claims = host.knowledge.claimsOn(id).map((owner) => {
      const packageName = owner.kind === 'component' ? owner.component.package : owner.package;
      return {
        kind: owner.kind,
        ...(owner.kind === 'component'
          ? { component: referenceComponents([owner.component.id], host)[0]! }
          : { subject: owner.subject }),
        package: packageName,
        publishedVersion: versions.get(packageName) ?? null,
        ...describeClaim(owner.claim),
      };
    });
    return {
      id: rule.id,
      title: rule.title,
      loupeVersion: LOUPE_VERSION,
      claimed: claims.length > 0,
      claims,
      decisions: host.decisions.forRule(id).map(describeDecision),
      ...(claims.length > 0
        ? {}
        : {
            message: `Cinder makes no claim on ${rule.id}. That says nothing either way: check the component and the page.`,
          }),
    };
  },
});

const decisionsInput = z.object({
  kind: z
    .enum(DECISION_KINDS)
    .optional()
    .describe(
      'Only decisions of this kind: "owner" (the owner decided), "design" (an agreed design), "accepted-debt" (known and accepted) or "reviewed" (an adjudicated review finding).',
    ),
});

const decisionsOutput = z.looseObject({
  ...packageVersionFields,
  decisions: z
    .array(
      decisionOutputSchema.extend({
        components: z
          .array(z.string())
          .describe(
            'The ids of the components the decision concerns, which get_component takes. Empty for a rule that cuts across components, such as the ban on middle-dot separators.',
          ),
      }),
    )
    .describe('In the ledger’s order.'),
  total: z.number().int().describe('How many decisions the ledger holds of this kind.'),
});

const listDecisions = defineOperation<typeof decisionsInput, typeof decisionsOutput, KnowledgeHost>(
  {
    ...common,
    name: 'cinder.decisions.list',
    summary: 'List Cinder’s settled decisions',
    description:
      'List every decision the owner or the audit already settled about Cinder’s interface, each with what was decided, its kind, source, date and conditions, and the components it concerns. Cross-cutting decisions (no middle-dot separators, a disabled control never fades with opacity) name no component, so read the whole list, or filter it by kind, before you report one of them as a defect. get_component carries the decisions of one component, and get_rule_guidance the ones that settle a Loupe rule.',
    inputSchema: decisionsInput,
    outputSchema: decisionsOutput,
    producibleFaults: [],
    invoke: async ({ input, host, signal }) => {
      const versions = await host.publishedVersions(signal);
      const decisions = host.decisions.all(input.kind);
      return {
        ...describeCinderPackage(versions),
        decisions: decisions.map((decision) => ({
          ...describeDecision(decision),
          components: [...host.decisions.componentsOf(decision.id)],
        })),
        total: decisions.length,
      };
    },
  },
);

/** The operations, in the order the tools list. */
export const knowledgeOperations = [
  searchComponents,
  getComponent,
  compareComponents,
  getGuidance,
  findTokens,
  getRuleGuidance,
  listDecisions,
] as const;

/** The public name each operation's tool answers to. */
export const TOOL_NAMES: Readonly<Record<string, string>> = {
  [searchComponents.name]: 'search_components',
  [getComponent.name]: 'get_component',
  [compareComponents.name]: 'compare_components',
  [getGuidance.name]: 'get_guidance',
  [findTokens.name]: 'find_tokens',
  [getRuleGuidance.name]: 'get_rule_guidance',
  [listDecisions.name]: 'list_decisions',
};
