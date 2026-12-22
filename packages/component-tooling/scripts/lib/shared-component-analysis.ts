import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { Project, ts } from 'ts-morph';
import { generateSchemaForComponent } from '../generate-component-schema.ts';
import { analyzeComponent } from './component-analysis.ts';
import { isSourceTypeModule } from './component-control-analysis.ts';

/** Resolve owned workspace modules through their source exports, even when declarations exist. */
export function createComponentProject(repositoryRoot: string, types?: string[]): Project {
  return new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: false,
    ...(types === undefined ? {} : { compilerOptions: { types } }),
    resolutionHost: (host, getCompilerOptions) => {
      // Reuse resolution within this component only. The next edit gets a new project.
      const resolutionCache = ts.createModuleResolutionCache(
        repositoryRoot,
        ts.sys.useCaseSensitiveFileNames ? (path) => path : (path) => path.toLowerCase(),
        getCompilerOptions(),
      );
      return {
        resolveModuleNames(moduleNames, containingFile) {
          return moduleNames.map((name) => {
            if (name.startsWith('@lostgradient/')) {
              try {
                const path = realpathSync(Bun.resolveSync(name, dirname(containingFile)));
                const within = relative(repositoryRoot, path);
                const extension = path.endsWith('.tsx')
                  ? ts.Extension.Tsx
                  : path.endsWith('.ts') && !path.endsWith('.d.ts')
                    ? ts.Extension.Ts
                    : path.endsWith('.json')
                      ? ts.Extension.Json
                      : undefined;
                if (
                  extension !== undefined &&
                  !isAbsolute(within) &&
                  within !== '..' &&
                  !within.startsWith(`..${sep}`) &&
                  // The alias reader also reads source subpaths from installed packages.
                  // Resolve the same file even when an exports.types target exists.
                  (!within.split(sep).includes('node_modules') || isSourceTypeModule(name))
                ) {
                  return { resolvedFileName: path, extension, isExternalLibraryImport: false };
                }
              } catch {
                // Non-workspace and unresolved specifiers use TypeScript's normal resolution.
              }
            }
            return ts.resolveModuleName(
              name,
              containingFile,
              getCompilerOptions(),
              host,
              resolutionCache,
            ).resolvedModule;
          });
        },
      };
    },
  });
}

/** Build both projections with one project that is discarded after this component. */
export async function analyzeSharedComponent(options: {
  filePath: string;
  repositoryRoot: string;
  importPath: string;
}) {
  const project = createComponentProject(options.repositoryRoot);
  const componentName = basename(options.filePath, '.svelte');
  const schema = generateSchemaForComponent({
    project,
    componentName,
    typesFilePath: options.filePath.replace(/\.svelte$/, '.types.ts'),
  }).schema;
  const analysis = await analyzeComponent(options.filePath, { ...options, project });
  const { bindings, dependencies, ...rawPlayground } = analysis;
  const playground = {
    ...rawPlayground,
    props: rawPlayground.props.map((prop) => {
      const value = schema.properties[prop.name]?.default;
      return value === undefined ? prop : { ...prop, defaultValue: value };
    }),
    ...(schema.metadata?.unsupportedProps?.some(
      (prop) => prop.required === true && prop.reason === 'function-or-snippet',
    )
      ? { isCompound: true }
      : {}),
  };
  return { schema, facts: { bindings, dependencies, rawPlayground }, playground };
}
