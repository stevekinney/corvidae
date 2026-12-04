const rootImport = /^([ \t]*)import \{([^}]*)\} from '@lostgradient\/cinder';$/gm;

/**
 * Rewrite a published page's named imports from Cinder's root into one import per component, after
 * the shared stylesheet the root would have brought.
 *
 * Workspace source imports the root barrel, but published Cinder's root brings every component's
 * stylesheet into the host's page, while a component subpath brings only its own.
 */
export function importCinderComponentsByPath(script: string): string {
  const rewritten = script.replace(rootImport, (_match, indent: string, names: string) => {
    const components = names
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => {
        if (!/^[A-Z][A-Za-z0-9]*$/.test(name))
          throw new Error(`Cannot import ${name} from Cinder by component path`);
        const directory = name.replace(/(?<=[a-z0-9])(?=[A-Z])/g, '-').toLowerCase();
        return `${indent}import ${name} from '@lostgradient/cinder/${directory}';`;
      });
    return [`${indent}import '@lostgradient/cinder/styles';`, ...components].join('\n');
  });
  if (/['"]@lostgradient\/cinder['"]/.test(rewritten))
    throw new Error('A published page still imports the Cinder root');
  return rewritten;
}
