/**
 * Keep descriptive badges and captions beside their fields.
 *
 * Owner complaint (2026-11-26, Temporal UI Executions filter): "This alignment is absolutely
 * unacceptable." The "Keyword" Badge and "System" caption described a field three rows above
 * the "Add to the query" Button and sat below its label line. The standing rule is recorded in
 * Temporal UI Owner Rules, "Menus and controls", and Exemplar Action Row Holds Field Metadata.
 *
 * Reports a parent with a direct Button and Badge or caption Text. Svelte blocks are transparent.
 * The count allowlist only shrinks. Runs from the root `lint:guards` script.
 */

import { parse, type AST } from 'svelte/compiler';

import { lineOf, runCountGuard } from './owner-rule-guard-support';

export const SCANNED_DIRECTORIES = [
  'applications/interborough/src',
  'components/chat/src',
  // Cinder's examples, in the examples workspace, and those beside each Editor component, without
  // the components themselves.
  'components/examples/src/components/*/examples',
  'components/editor/src/lib/components/*/examples',
  'applications/playground/src',
];
export const ALLOWLIST_PATH = 'scripts/action-row-metadata-allowlist.json';
export const EXCLUDED_FILES = /(\.test-harness|\.test-fixture|-fixture|\.fixture|-mock)\.svelte$/;

function* directChildren(fragment: AST.Fragment | null | undefined): Generator<AST.ElementLike> {
  for (const node of fragment?.nodes ?? []) {
    if ('attributes' in node && 'fragment' in node) yield node;
    else if (node.type === 'IfBlock') {
      yield* directChildren(node.consequent);
      yield* directChildren(node.alternate);
    } else if (node.type === 'EachBlock') {
      yield* directChildren(node.body);
      yield* directChildren(node.fallback);
    } else if (node.type === 'KeyBlock') {
      yield* directChildren(node.fragment);
    } else if (node.type === 'SnippetBlock') {
      yield* directChildren(node.body);
    } else if (node.type === 'AwaitBlock') {
      yield* directChildren(node.pending);
      yield* directChildren(node.then);
      yield* directChildren(node.catch);
    }
  }
}

function isCaption(node: AST.ElementLike): boolean {
  return (
    node.name === 'Text' &&
    node.attributes.some(
      (attribute) =>
        attribute.type === 'Attribute' &&
        attribute.name === 'variant' &&
        Array.isArray(attribute.value) &&
        attribute.value.length === 1 &&
        attribute.value[0]?.type === 'Text' &&
        attribute.value[0].data === 'caption',
    )
  );
}

/** Finds each action row with field metadata, as a line and diagnostic for the parent tag. */
export function findActionRowMetadata(source: string): string[] {
  const sites: string[] = [];
  function inspect(node: AST.ElementLike) {
    const children = [...directChildren(node.fragment)];
    if (
      children.some((child) => child.name === 'Button') &&
      children.some((child) => child.name === 'Badge' || isCaption(child))
    ) {
      sites.push(
        `${lineOf(source, node.start)} - Button shares a parent with a Badge or caption Text`,
      );
    }
    children.forEach(inspect);
  }
  for (const node of directChildren(parse(source, { modern: true }).fragment)) inspect(node);
  return sites;
}

if (import.meta.main) {
  await runCountGuard({
    name: 'check-action-row-metadata',
    advice:
      'a Button shares a parent with a Badge or caption Text. Put descriptive badges and captions beside the field they describe.',
    passed: 'action rows hold only actions beyond the allowlist',
    directories: SCANNED_DIRECTORIES,
    extensions: new Set(['.svelte']),
    exclude: EXCLUDED_FILES,
    allowlistPath: ALLOWLIST_PATH,
    find: findActionRowMetadata,
  });
}
