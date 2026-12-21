/**
 * Example metadata extraction for `.example.svelte` files.
 *
 * Every page title and description shown in the playground is sourced from the
 * `export const title = '…'` / `export const description = '…'` declarations in
 * an example file's module script. This module owns the static extraction
 * so `server.ts` has a single, testable source of truth — the pure string
 * parser is separated from the file read so it can be unit-tested without
 * touching the filesystem.
 */

import ts from 'typescript';

/** Parsed metadata for a single example file. */
export type ExampleMetadata = {
  /** Display title; falls back to `'Untitled'` when no `title` export exists. */
  title: string;
  /** Optional description; omitted entirely when no `description` export exists. */
  description?: string;
  /** True when the example should be promoted on the documentation Overview. */
  featured?: boolean;
};

type MetadataDeclaration = { initializer: ts.Expression | undefined; constant: boolean };

function metadataDeclarations(source: string): Map<string, MetadataDeclaration[]> {
  const module = source.match(/<script\b[^>]*\bmodule\b[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? source;
  const file = ts.createSourceFile(
    'example.ts',
    module,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const fields = new Map<string, MetadataDeclaration[]>();
  for (const statement of file.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        !['title', 'description', 'featured'].includes(declaration.name.text)
      )
        continue;
      const name = declaration.name.text;
      fields.set(name, [
        ...(fields.get(name) ?? []),
        {
          initializer: declaration.initializer,
          constant: Boolean(statement.declarationList.flags & ts.NodeFlags.Const),
        },
      ]);
    }
  }
  return fields;
}

function literal(declaration: MetadataDeclaration | undefined): string | undefined {
  const value = declaration?.initializer;
  return declaration?.constant &&
    value &&
    (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
    ? value.text
    : undefined;
}

/**
 * Extract title/description from example source text. Pure — no I/O.
 *
 * Supports single-quoted, double-quoted, and template-literal (backtick)
 * strings, including escaped characters. Template
 * literals with `${...}` interpolations are intentionally not supported —
 * example metadata is a static label, not a computed expression.
 *
 * A missing `title` export falls back to `'Untitled'` rather than throwing; a
 * missing `description` export is omitted from the result entirely (never set
 * to an empty string).
 */
export function extractExampleMetadataFromSource(source: string): ExampleMetadata {
  const fields = metadataDeclarations(source);
  const meta: ExampleMetadata = {
    title: literal(fields.get('title')?.[0]) ?? 'Untitled',
  };
  const descriptionBody = literal(fields.get('description')?.[0]);
  if (descriptionBody !== undefined) {
    meta.description = descriptionBody;
  }
  if (
    fields.get('featured')?.[0]?.constant &&
    fields.get('featured')?.[0]?.initializer?.kind === ts.SyntaxKind.TrueKeyword
  ) {
    meta.featured = true;
  }
  return meta;
}

/** Require a single module with static, nonempty public metadata. */
export function requireExampleMetadata(
  source: string,
  scenario: string,
): ExampleMetadata & { description: string } {
  if ([...source.matchAll(/<script\b[^>]*\bmodule\b[^>]*>([\s\S]*?)<\/script>/g)].length !== 1)
    throw new Error(`${scenario}: expected one module script`);
  const fields = metadataDeclarations(source);
  for (const name of ['title', 'description', 'featured']) {
    if ((fields.get(name)?.length ?? 0) > 1) throw new Error(`${scenario}: duplicate ${name}`);
  }
  const title = literal(fields.get('title')?.[0]);
  const description = literal(fields.get('description')?.[0]);
  const featured =
    fields.get('featured')?.[0]?.constant &&
    fields.get('featured')?.[0]?.initializer?.kind === ts.SyntaxKind.TrueKeyword;
  const metadata = {
    title: title ?? 'Untitled',
    description,
    ...(featured ? { featured: true } : {}),
  };
  if (!metadata.title || metadata.title === 'Untitled' || !metadata.description)
    throw new Error(`${scenario}: title and description must be nonempty static string literals`);
  if (fields.has('featured') && !metadata.featured)
    throw new Error(`${scenario}: featured must be true or absent`);
  return { ...metadata, description: metadata.description };
}

/**
 * Read an example file and extract its title/description metadata. Thin I/O
 * wrapper around {@link extractExampleMetadataFromSource}.
 *
 * Warns once per read when the file is missing a `title` export and the title
 * therefore falls back to `'Untitled'`, so authors get a nudge to add one
 * without the dev server failing. `example-metadata.test.ts` is the hard gate
 * over the examples on disk; this is the soft runtime signal.
 */
export async function readExampleMetadata(filePath: string): Promise<ExampleMetadata> {
  const source = await Bun.file(filePath).text();
  const meta = extractExampleMetadataFromSource(source);
  if (meta.title === 'Untitled') {
    console.warn(`[playground] example missing title: ${filePath}`);
  }
  return meta;
}

/** Resolve common JavaScript string escape sequences in a captured literal body. */
export function unescapeStringLiteral(raw: string): string {
  return raw.replace(/\\(.)/g, (_match, char: string) => {
    switch (char) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case '\\':
        return '\\';
      case "'":
        return "'";
      case '"':
        return '"';
      case '`':
        return '`';
      default:
        return char;
    }
  });
}
