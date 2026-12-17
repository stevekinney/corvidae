/**
 * The three tools of the Cinder MCP server, defined as catalog operations so the MCP mount serves
 * them: `search_components`, `get_component` and `compare_components`. Their names, input schemas
 * and output schemas are a public wire contract.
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
} from './component-knowledge.ts';
import { PACKAGE_NAMES } from './component-packages.ts';
import { constraintsSchema, exampleSchema, type KnowledgeAsset } from './knowledge-asset.ts';

/** What the operations read: the parsed manifests, and one component's detail on demand. */
export type KnowledgeHost = {
  readonly knowledge: ComponentKnowledge;
  readonly readAsset: (
    component: KnowledgeComponent,
    signal: AbortSignal | undefined,
  ) => Promise<KnowledgeAsset>;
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

const getOutput = componentSchema.extend({
  props: z.record(z.string(), z.unknown()).describe("The component's props as a JSON Schema."),
  variables: z.array(z.string()).describe('The CSS custom properties that restyle the component.'),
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
      props: asset.props,
      variables: asset.variables,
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

/** The operations, in the order the tools list. */
export const knowledgeOperations = [searchComponents, getComponent, compareComponents] as const;

/** The public name each operation's tool answers to. */
export const TOOL_NAMES: Readonly<Record<string, string>> = {
  [searchComponents.name]: 'search_components',
  [getComponent.name]: 'get_component',
  [compareComponents.name]: 'compare_components',
};
