/**
 * A component's detail among the static assets: one JSON file per component, written by the build
 * (`write-knowledge-assets.ts`) and read by the Worker through its asset binding, besides one file
 * naming each package's published version. Nothing here touches the file system, so the Worker
 * bundles it.
 *
 * The files are the Worker's own: it reads them through its `ASSETS` binding, and answers a direct
 * request for the directory with 404 (`mcp-endpoint.ts`).
 */

import { z } from 'zod';

/** The directory the build writes the knowledge assets to, under the site's root. */
export const KNOWLEDGE_DIRECTORY = '/mcp-knowledge';

/** `@lostgradient/chat` is `chat`: the package's name without its scope. */
function packageSegment(packageName: string): string {
  return packageName.replace(/^@[^/]+\//u, '');
}

/** The URL path of one component's detail, which the manifest's own id and package name build. */
export function knowledgeAssetPath(packageName: string, componentId: string): string {
  return `${KNOWLEDGE_DIRECTORY}/${packageSegment(packageName)}/${componentId}.json`;
}

/** The URL path of the file that names each package's published version. */
export const KNOWLEDGE_PACKAGES_PATH = `${KNOWLEDGE_DIRECTORY}/packages.json`;

/**
 * Each package's latest version on npm when the knowledge was written, or `null` when the package
 * is unpublished or the registry could not be reached. The answers describe `main`, which may be
 * newer than this version.
 */
export const knowledgePackagesSchema = z.object({
  packages: z.array(z.object({ name: z.string(), publishedVersion: z.string().nullable() })),
});

/** One worked example of a component: what the tools publish, and no more. */
export const exampleSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  code: z.string(),
});

const constraintExampleSchema = z.looseObject({
  title: z.string().optional(),
  code: z.string().optional(),
  violates: z
    .string()
    .optional()
    .describe('On an invalid example, the id of the rule the example breaks.'),
});

/** The prop objects one rule is tested with, as the authored constraints schema allows them. */
const ruleExamplesSchema = z
  .looseObject({
    valid: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Prop objects that satisfy the rule.'),
    invalid: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Prop objects that break the rule.'),
  })
  .describe('Representative prop objects the rule accepts and rejects.');

/**
 * One test of a rule: a prop's value, its presence, a non-empty string, a passed snippet, or a
 * combination (`allOf`, `anyOf`) of other tests. Exactly one key of the test is its kind.
 */
const constraintPredicateSchema = z
  .looseObject({
    prop: z.string().optional().describe('The prop the test reads.'),
    equals: z.unknown().optional().describe('The value the prop must equal.'),
    exists: z.boolean().optional().describe('The prop must be present.'),
    nonEmpty: z.boolean().optional().describe('The prop must be a non-empty string.'),
    snippet: z.string().optional().describe('The snippet prop that must be passed.'),
    get allOf() {
      return z
        .array(constraintPredicateSchema)
        .optional()
        .describe('Every one of these tests must hold.');
    },
    get anyOf() {
      return z
        .array(constraintPredicateSchema)
        .optional()
        .describe('At least one of these tests must hold.');
    },
  })
  .meta({ id: 'ConstraintPredicate' });

const constraintRuleSchema = z.looseObject({
  id: z.string(),
  severity: z
    .string()
    .describe(
      'How severe a violation is: "error", "warning" or "info" today. A new value may follow.',
    ),
  kind: z
    .string()
    .describe(
      'How the tests in `of` combine: "exactlyOne", "anyOf", "allOf" or "requires" today. A new value may follow.',
    ),
  description: z.string().describe('What must hold, as a positive statement.'),
  when: constraintPredicateSchema.optional().describe('The rule applies only when this holds.'),
  of: z.array(constraintPredicateSchema),
  examples: ruleExamplesSchema.optional(),
});

/** The rules a component enforces across its props, as its authored constraints document states them. */
export const constraintsSchema = z.looseObject({
  summary: z.string().optional(),
  rules: z.array(constraintRuleSchema),
  examples: z
    .looseObject({
      valid: z.array(constraintExampleSchema).optional(),
      invalid: z.array(constraintExampleSchema).optional(),
    })
    .optional()
    .describe('Usages that satisfy the rules and usages that break them.'),
});

/** What the `get_component` tool adds to a component's manifest entry. */
export const knowledgeAssetSchema = z.object({
  props: z.record(z.string(), z.unknown()),
  variables: z.array(z.string()),
  /** The design tokens the component's stylesheets read with `var()`, sorted. */
  tokensRead: z.array(z.string()),
  examples: z.array(exampleSchema).optional(),
  constraints: constraintsSchema.optional(),
});

export type KnowledgeAsset = z.infer<typeof knowledgeAssetSchema>;
