/**
 * The three tools of the Cinder MCP server, defined as catalog operations so the MCP mount serves
 * them: `search_components`, `get_component` and `compare_components`. Their names, input schemas
 * and output schemas are a public wire contract.
 */

import { defineOperation } from '@lostgradient/backchannel';
import { z } from 'zod';

import {
  hasSearchableWord,
  type ComponentKnowledge,
  type KnowledgeComponent,
} from './component-knowledge.ts';
import { PACKAGE_NAMES } from './component-packages.ts';
import type { KnowledgeAsset } from './knowledge-asset.ts';

/** What the operations read: the parsed manifests, and one component's detail on demand. */
export type KnowledgeHost = {
  readonly knowledge: ComponentKnowledge;
  readonly readAsset: (
    component: KnowledgeComponent,
    signal: AbortSignal | undefined,
  ) => Promise<KnowledgeAsset>;
};

/** The most results one search returns. */
export const MAXIMUM_SEARCH_LIMIT = 50;
/** The most components one comparison takes. */
export const MAXIMUM_COMPARED_COMPONENTS = 12;
/** The longest identifier or query a call may carry. */
export const MAXIMUM_TEXT_LENGTH = 200;

const text = z.string().min(1).max(MAXIMUM_TEXT_LENGTH);

const componentShape = {
  package: z.string().describe('The npm package the component belongs to.'),
  version: z
    .string()
    .describe("The package's version. `workspace` means the unreleased main branch."),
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
      z.object({
        reason: z.string().describe('The situation the component does not fit.'),
        alternative: z.string().optional().describe('The component to use instead.'),
      }),
    )
    .describe('Situations the component does not fit.'),
  related: z.array(z.string()),
  overlapFamilies: z
    .array(z.string())
    .describe('Groups of components that do similar jobs, so a choice between them needs care.'),
  hasExamples: z.boolean(),
  hasConstraints: z.boolean(),
  accessibility: z
    .object({
      pattern: z.string().optional(),
      keyboard: z.array(z.object({ keys: z.string(), action: z.string() })).optional(),
      notes: z.array(z.string()).optional(),
    })
    .optional()
    .describe(
      'The accessibility pattern, keyboard interaction and notes, where the component has them.',
    ),
};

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

const searchOutput = z.object({
  results: z.array(
    z.object({
      ...componentShape,
      score: z.number().describe('How well the component matches. Higher is better.'),
      matched: z.array(z.string()).describe('Which fields of the component matched.'),
    }),
  ),
});

export const searchComponents = defineOperation<
  typeof searchInput,
  typeof searchOutput,
  KnowledgeHost
>({
  ...common,
  name: 'cinder.components.search',
  summary: 'Search Cinder components',
  description:
    'Search the components of Cinder core, Chat, Editor and Terminal by what they are for. Each result names its package, import specifier and version.',
  inputSchema: searchInput,
  outputSchema: searchOutput,
  producibleFaults: ['Unprocessable'],
  invoke: async ({ input, host }) => {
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
    return { results: hits.map((hit) => ({ ...hit, matched: [...hit.matched] })) };
  },
});

const getInput = z.object({
  id: text.describe('A component identifier from a search result, such as "button".'),
});

const getOutput = z.object({
  ...componentShape,
  props: z.record(z.string(), z.unknown()).describe("The component's props as a JSON Schema."),
  variables: z.array(z.string()).describe('The CSS custom properties that restyle the component.'),
  examples: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe('Worked examples with their source code, where the component has them.'),
  constraints: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Rules the component enforces, where it has them.'),
});

export const getComponent = defineOperation<typeof getInput, typeof getOutput, KnowledgeHost>({
  ...common,
  name: 'cinder.components.get',
  summary: 'Get a Cinder component',
  description:
    'Read how to use one component: its purpose, when to use it and when not, its props schema, its CSS variables, its examples, its constraints and its accessibility notes.',
  inputSchema: getInput,
  outputSchema: getOutput,
  producibleFaults: ['NotFound'],
  invoke: async ({ input, host, signal }) => {
    const component = host.knowledge.find(input.id);
    if (component === undefined) {
      throw {
        code: 'NotFound',
        message: `Unknown component "${input.id}".`,
        data: { resource: 'component', identifier: input.id },
        remediation: oneLine(
          `Did you mean ${host.knowledge.suggest(input.id).join(', ')}? Search with search_components to find the identifier.`,
        ),
      };
    }
    const asset = await host.readAsset(component, signal);
    return {
      ...component,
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

const compareOutput = z.object({
  components: z.array(z.object(componentShape)),
  sharedOverlapFamilies: z
    .record(z.string(), z.array(z.string()))
    .describe('Each overlap family that holds more than one of the compared components.'),
  guidance: z.array(z.string()),
});

const COMPARISON_GUIDANCE = [
  'Start with purpose, then use useWhen and avoidWhen as the tiebreaker.',
  'If the components share an overlap family, prefer the component whose avoidWhen entries do not describe your scenario.',
  'Read a component with get_component before you generate code that uses it.',
];

export const compareComponents = defineOperation<
  typeof compareInput,
  typeof compareOutput,
  KnowledgeHost
>({
  ...common,
  name: 'cinder.components.compare',
  summary: 'Compare Cinder components',
  description:
    'Compare two or more components that could do the same job, by when each fits and when it does not.',
  inputSchema: compareInput,
  outputSchema: compareOutput,
  producibleFaults: ['NotFound', 'Unprocessable'],
  invoke: async ({ input, host }) => {
    const unknown = input.ids.filter((requested) => host.knowledge.find(requested) === undefined);
    if (unknown.length > 0) {
      throw {
        code: 'NotFound',
        message: `Unknown ${unknown.length === 1 ? 'component' : 'components'} ${unknown.map((requested) => `"${requested}"`).join(', ')}.`,
        data: { resource: 'component', identifier: unknown[0] },
        remediation: oneLine(
          unknown
            .map(
              (requested) =>
                `For "${requested}" try ${host.knowledge.suggest(requested, 3).join(', ')}.`,
            )
            .join(' '),
        ),
      };
    }
    const found = input.ids.flatMap((requested) => host.knowledge.find(requested) ?? []);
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
    return {
      components,
      sharedOverlapFamilies: Object.fromEntries(
        Object.entries(sharedOverlapFamilies).map(([family, members]) => [family, [...members]]),
      ),
      guidance: COMPARISON_GUIDANCE,
    };
  },
});

/** The operations, in the order the tools list. */
export const knowledgeOperations = [searchComponents, getComponent, compareComponents] as const;

/** The public name each operation's tool answers to. */
export const TOOL_NAMES: Readonly<Record<string, string>> = {
  [searchComponents.name]: 'search_components',
  [getComponent.name]: 'get_component',
  [compareComponents.name]: 'compare_components',
};
