import { basename } from 'node:path';
import { Project } from 'ts-morph';
import { generateSchemaForComponent } from '../generate-component-schema.ts';
import { analyzeComponent } from './component-analysis.ts';

/** Build both projections with one project that is discarded after this component. */
export async function analyzeSharedComponent(options: {
  filePath: string;
  repositoryRoot: string;
  importPath: string;
}) {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: false,
  });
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
