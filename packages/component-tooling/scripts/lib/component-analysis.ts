import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { Project } from 'ts-morph';
import type { PropManifest } from './component-analysis-types.ts';
import { resetControlAnalysis, sourceDependencies } from './component-control-analysis.ts';
import { extractTypeInfo } from './component-type-analysis.ts';
import { extractPropsFromSvelteAst, type RawPropEntry } from './svelte-props.ts';

export type ComponentAnalysis = {
  name: string;
  kebabName: string;
  file: string;
  importPath: string;
  props: PropManifest[];
  isCompound?: boolean;
  dependencies: string[];
  bindings: RawPropEntry[];
};

/** Analyze one component with a project reserved for that component. */
export async function analyzeComponent(
  filePath: string,
  options: { project: Project; repositoryRoot: string; importPath: string },
): Promise<ComponentAnalysis> {
  const { project, repositoryRoot, importPath } = options;
  const relativePath = (path: string): string => {
    const result = relative(repositoryRoot, path);
    if (result === '..' || result.startsWith(`..${sep}`) || isAbsolute(result)) {
      throw new Error('Component analysis source is outside the repository');
    }
    return result.replaceAll(sep, '/');
  };
  const source = await Bun.file(filePath).text();
  const kebabName = basename(filePath, '.svelte');
  const name = kebabName.replace(/(^|-)([a-z])/g, (_, _separator, char: string) =>
    char.toUpperCase(),
  );
  const { bindings, forwarded } = extractPropsFromSvelteAst(source);
  const childPath = forwarded && join(dirname(filePath), forwarded.source);
  const direct = new Set(bindings.map((prop) => prop.name));
  if (childPath && forwarded) {
    const child = extractPropsFromSvelteAst(await Bun.file(childPath).text());
    for (const prop of child.bindings) {
      if (!direct.has(prop.name) && !forwarded.overridden.has(prop.name)) {
        // A child's $bindable does not make the wrapper bindable.
        bindings.push({ ...prop, bindable: false });
      }
    }
  }
  const candidates = bindings.filter(
    (prop) =>
      prop.name !== 'class' &&
      prop.name !== 'rest' &&
      !prop.name.startsWith('aria-') &&
      !prop.name.includes(':') &&
      !(prop.localName !== undefined && prop.localName.startsWith('_')),
  );
  const typesPath = filePath.replace(/\.svelte$/, '.types.ts');
  const typesFile = Bun.file(typesPath);
  const hasTypes = await typesFile.exists();
  const moduleSource = /<script[^>]*\bmodule\b[^>]*>([\s\S]*?)<\/script>/.exec(source)?.[1] ?? '';
  const indexPath = join(dirname(filePath), 'index.ts');
  const indexFile = Bun.file(indexPath);
  const hasIndex = await indexFile.exists();
  const indexSource = hasIndex ? await indexFile.text() : '';
  const isCompound = /Object\.assign\(\s*[A-Za-z_$][\w$]*\s*,/.test(
    indexSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''),
  );
  resetControlAnalysis();
  const syntheticPath = join(dirname(filePath), `__synthetic-${name}.ts`);
  const onlyTypeReexport =
    /^\s*export\s+type\s*\{[\w\s,]+\}\s*from\s*['"]([^'"]+)['"]\s*;?\s*$/.exec(moduleSource);
  const existing =
    onlyTypeReexport?.[1] === `./${basename(typesPath)}`
      ? project.getSourceFile(typesPath)
      : undefined;
  const synthetic =
    existing ??
    project.createSourceFile(
      syntheticPath,
      `${moduleSource}\n${hasTypes ? await typesFile.text() : ''}`,
    );
  try {
    const typeInfo =
      candidates.length > 0
        ? extractTypeInfo(
            synthetic,
            name,
            candidates.map((prop) => prop.name),
          )
        : new Map();
    // Order forwarded controls by the public declaration and omit child-only inputs.
    const byName = new Map(candidates.map((prop) => [prop.name, prop]));
    const rawProps = forwarded
      ? [...new Set([...typeInfo.keys(), ...direct])].flatMap((key) => byName.get(key) ?? [])
      : candidates;
    const props = rawProps.map((prop): PropManifest => {
      const info = typeInfo.get(prop.name);
      return {
        name: prop.name,
        control: info?.control ?? { kind: 'unknown', rawType: '?' },
        bindable: prop.bindable,
        optional: info?.optional ?? false,
        ...(prop.defaultProvenance === 'static' && prop.defaultValue !== undefined
          ? { defaultValue: prop.defaultValue }
          : {}),
        ...(info?.description !== undefined ? { description: info.description } : {}),
      };
    });
    const sources = project
      .getProgram()
      .compilerObject.getSourceFiles()
      .map((file) => file.fileName);
    const dependencies = [
      ...new Set([
        filePath,
        ...(childPath ? [childPath] : []),
        ...(hasTypes ? [typesPath] : []),
        ...(hasIndex ? [indexPath] : []),
        ...sourceDependencies,
        ...sources,
      ]),
    ]
      .filter((path) => {
        const candidate = relative(repositoryRoot, path);
        return (
          path !== syntheticPath &&
          !isAbsolute(candidate) &&
          candidate !== '..' &&
          !candidate.startsWith(`..${sep}`) &&
          !candidate.split(sep).includes('node_modules')
        );
      })
      .map(relativePath)
      .toSorted();
    const prefix = `${repositoryRoot}${sep}`;
    const normalize = (value: unknown): unknown => {
      if (typeof value === 'string') return value.replaceAll(prefix, '');
      if (Array.isArray(value)) return value.map(normalize);
      if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [key, normalize(entry)]),
        );
      }
      return value;
    };
    const normalizedProps = normalize(props) as PropManifest[];
    return {
      name,
      kebabName,
      file: relativePath(filePath),
      importPath,
      props: normalizedProps,
      ...(isCompound ? { isCompound: true } : {}),
      dependencies,
      bindings: normalize(rawProps) as RawPropEntry[],
    };
  } finally {
    if (!existing) project.removeSourceFile(synthetic);
  }
}
