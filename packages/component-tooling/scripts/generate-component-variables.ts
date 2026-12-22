/**
 * Extracts CSS custom-property declarations (`--cinder-*`) for a single
 * component directory and emits both a JSON list and a TypeScript module.
 *
 * Uses `postcss` to walk the AST so comments and `var(--x, fallback)`
 * consumption are correctly excluded.
 */

import { join } from 'node:path';

import { readdir } from 'node:fs/promises';
import { parse, type AtRule, type Declaration } from 'postcss';

const PREFIX = '--cinder-';

type RegistryEntry = { component?: unknown; cssProperty?: unknown; public?: unknown };
const registryCache = new Map<string, Promise<RegistryEntry[]>>();

export function resolveRegistryPath(componentDirectory: string): string {
  // The registry belongs to the tokens workspace, a sibling of every component workspace.
  const packageRoot = join(componentDirectory, '..', '..', '..');
  return join(packageRoot, '..', 'tokens', 'src', 'tokens', 'registry.generated.json');
}

/**
 * Corpus-owned tokens are emitted by the shared `:root` stylesheet, so they
 * no longer appear as declarations in a component's CSS. Keep them in the
 * component variable entrypoint nevertheless: the variables subpath is the
 * public discovery surface consumed by the CLI, MCP, and generated README.
 */
export async function readCorpusVariables(
  componentDirectory: string,
  componentName: string,
  registryOverride?: unknown,
): Promise<Set<string>> {
  const registryPath = resolveRegistryPath(componentDirectory);
  let registryPromise =
    registryOverride === undefined ? registryCache.get(registryPath) : undefined;
  if (registryOverride === undefined && !registryPromise) {
    registryPromise = (async () => {
      const registryFile = Bun.file(registryPath);
      if (!(await registryFile.exists())) return [];
      const parsed: unknown = JSON.parse(await registryFile.text());
      return registryEntries(parsed);
    })();
    registryCache.set(registryPath, registryPromise);
  }
  const entries =
    registryOverride === undefined ? await registryPromise! : registryEntries(registryOverride);
  return new Set(
    entries
      .filter((entry) => entry.component === componentName && entry.public === true)
      .map((entry) => entry.cssProperty)
      .filter(
        (property): property is string =>
          typeof property === 'string' && property.startsWith(PREFIX),
      ),
  );
}

function registryEntries(value: unknown): RegistryEntry[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('entries' in value) ||
    !Array.isArray(value.entries)
  )
    return [];
  return value.entries.filter(
    (entry): entry is RegistryEntry => typeof entry === 'object' && entry !== null,
  );
}

export interface VariablesResult {
  variables: readonly string[];
  variablesJson: string;
}

export interface GenerateVariablesOptions {
  /** Absolute path to the component directory containing `<name>.css`. */
  componentDirectory: string;
  /** The component's directory name (used to derive sibling .css files). */
  componentName: string;
  /** An in-memory registry produced with the source currently being refreshed. */
  registry?: unknown;
}

/**
 * Extract declared CSS custom properties (`--cinder-*`) from every `.css` file
 * in the component directory. Includes `@property --cinder-*` at-rules.
 * Excludes declarations explicitly marked `@runtime-state`, consumption via
 * `var(--cinder-*, fallback)`, comments, and declarations on the right-hand
 * side of another declaration.
 */
export async function generateVariablesForComponent(
  options: GenerateVariablesOptions,
): Promise<VariablesResult> {
  const { componentDirectory } = options;
  const entries = await readdir(componentDirectory);
  const cssFiles = entries.filter((name) => name.endsWith('.css')).toSorted();

  const collected = await readCorpusVariables(
    componentDirectory,
    options.componentName,
    options.registry,
  );

  for (const cssFile of cssFiles) {
    const filePath = join(componentDirectory, cssFile);
    const source = await Bun.file(filePath).text();
    const root = parse(source, { from: filePath });

    root.walkDecls((decl: Declaration) => {
      if (decl.prop.startsWith(PREFIX) && !isRuntimeStateDeclaration(decl)) {
        collected.add(decl.prop);
      }
    });

    root.walkAtRules('property', (atRule: AtRule) => {
      const params = atRule.params.trim();
      if (params.startsWith(PREFIX)) collected.add(params);
    });
  }

  const variables = [...collected].toSorted();
  const variablesJson = JSON.stringify(variables, null, 2) + '\n';
  return { variables, variablesJson };
}

/** Runtime-state variables are implementation details, not theme overrides. */
function isRuntimeStateDeclaration(declaration: Declaration): boolean {
  const previous = declaration.prev();
  return previous?.type === 'comment' && previous.text.trim() === '@runtime-state';
}
