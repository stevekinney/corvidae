import {
  sveltePlugin as createSveltePlugin,
  type SvelteOptions,
} from '@lostgradient/bun-plugin-svelte';
import type { BunPlugin } from 'bun';
import ts from 'typescript';
import { hasAuthoredStyleBlock } from './authored-style-block.ts';
import { environmentConfiguration } from './environment-configuration.ts';

/** Svelte compiler output target. */
export type SvelteGenerationTarget = 'client' | 'server';

/** Options controlling the Svelte Bun plugin compiler. */
export type SvelteCompilerPluginOptions = {
  /** Output target. */
  generate?: SvelteGenerationTarget;
  /** Whether to inject compiled CSS. */
  injectCss?: boolean;
  /** Whether to compile in development mode. */
  development?: boolean;
  /** Decides whether a source may contain a style block. */
  allowStyleBlock?: (path: string) => boolean;
  /** Rewrites the source filename used by the compiler. */
  filename?: (path: string) => string;
  /** Directory used by the compiler to normalize filenames and CSS scope identities. */
  rootDir?: string;
  /** Transforms generated server output. */
  transformServerOutput?: (input: { code: string; path: string; dev: boolean }) => string;
};

/** Source location of a server component boundary call. */
export type ServerComponentBoundary = {
  /** Column containing the call. */
  column: number;
  /** Zero-based call index in the source. */
  index: number;
  /** Line containing the call. */
  line: number;
};

function hasModifier(
  node: ts.Node & { modifiers?: ts.NodeArray<ts.ModifierLike> },
  kind: ts.SyntaxKind,
): boolean {
  return node.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
}

function isServerComponentBoundaryCall(node: ts.CallExpression): boolean {
  const [firstArgument] = node.arguments;
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'component' &&
    node.arguments.length === 1 &&
    firstArgument !== undefined &&
    (ts.isArrowFunction(firstArgument) || ts.isFunctionExpression(firstArgument))
  );
}

function findDefaultComponentFunction(
  sourceFile: ts.SourceFile,
): ts.FunctionDeclaration | undefined {
  let defaultExportName: string | undefined;

  for (const statement of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name !== undefined &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
      hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
    ) {
      return statement;
    }

    if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
      defaultExportName = statement.expression.text;
    }
  }

  if (defaultExportName === undefined) return undefined;

  return sourceFile.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === defaultExportName,
  );
}

function parseJavaScript(source: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
}

const COMPONENT_BOUNDARY_TOKEN = /\.\s*component\s*\(/;

/** Finds component boundary calls with exactly one argument. */
export function findOneArgumentServerComponentBoundaries(
  source: string,
  fileName = 'component.js',
): ServerComponentBoundary[] {
  if (!COMPONENT_BOUNDARY_TOKEN.test(source)) return [];

  const sourceFile = parseJavaScript(source, fileName);
  const boundaries: ServerComponentBoundary[] = [];

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && isServerComponentBoundaryCall(node)) {
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      boundaries.push({
        column: position.character + 1,
        index: node.getStart(sourceFile),
        line: position.line + 1,
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return boundaries;
}

/** Preserves the identity of a server component while transforming its source. */
export function preserveServerComponentIdentity(source: string, fileName = 'component.js'): string {
  const sourceFile = parseJavaScript(source, fileName);
  const componentFunction = findDefaultComponentFunction(sourceFile);
  const componentName = componentFunction?.name?.text;
  if (componentFunction?.body === undefined || componentName === undefined) return source;

  const insertionIndexes: number[] = [];

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && isServerComponentBoundaryCall(node)) {
      const firstArgument = node.arguments[0];
      if (firstArgument !== undefined) insertionIndexes.push(firstArgument.getEnd());
    }

    ts.forEachChild(node, visit);
  }

  visit(componentFunction.body);

  if (insertionIndexes.length === 0) return source;

  let transformedSource = source;
  const sortedInsertionIndexes = Array.from(insertionIndexes);
  sortedInsertionIndexes.sort((left, right) => right - left);
  for (const insertionIndex of sortedInsertionIndexes) {
    transformedSource =
      transformedSource.slice(0, insertionIndex) +
      `, ${componentName}` +
      transformedSource.slice(insertionIndex);
  }
  return transformedSource;
}

// Parsing a component to look for a `<style>` block costs about half of compiling it, so the
// policy only parses a source whose text could hold one.
const STYLE_BLOCK_TOKEN = /<style[\s>]/;

/** Maps this repository's options onto `@lostgradient/bun-plugin-svelte`. */
function bunPluginSvelteOptions(options: SvelteCompilerPluginOptions): SvelteOptions {
  const { allowStyleBlock, filename, transformServerOutput } = options;
  const pluginOptions: SvelteOptions = {
    generate: options.generate ?? 'client',
    dev: options.development ?? environmentConfiguration().nodeEnv !== 'production',
    css: options.injectCss === true ? 'injected' : 'none',
    hmr: false,
    warningFilter: () => false,
  };

  if (filename !== undefined) pluginOptions.compileFilename = filename;
  if (options.rootDir !== undefined) {
    pluginOptions.compilerOptions = { rootDir: options.rootDir };
  }

  if (allowStyleBlock !== undefined) {
    pluginOptions.preprocess = (source, { kind, path }) => {
      if (
        kind === 'component' &&
        STYLE_BLOCK_TOKEN.test(source) &&
        hasAuthoredStyleBlock(source) &&
        !allowStyleBlock(path)
      ) {
        throw new Error(
          `[svelte-plugin] <style> block in ${path} is not allowed by this test compiler configuration.`,
        );
      }
      return undefined;
    };
  }

  if (transformServerOutput !== undefined) {
    pluginOptions.transform = (code, { dev, kind, path, side }) =>
      side === 'server' && kind === 'component'
        ? transformServerOutput({ code, path, dev })
        : undefined;
  }

  return pluginOptions;
}

/** Creates the Bun plugin used to compile Svelte source in tests. */
export function sveltePlugin(options: SvelteCompilerPluginOptions = {}): BunPlugin {
  return createSveltePlugin(bunPluginSvelteOptions(options));
}
