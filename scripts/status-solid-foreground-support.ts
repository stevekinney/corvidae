import { directoryGlob, workspaceParentDirectories } from './workspace-directories.ts';

/**
 * The `--cinder-status-*-solid` tokens are fills tuned to carry a contrasting label, and in the
 * light theme the warning and success fills are too light to be text or an icon on a raised
 * surface (about 1.98:1 and 3.67:1). Anything drawn in the foreground uses the matching
 * `--cinder-status-*-text` token instead. This guard fails when a `color` declaration takes a
 * `-solid` token directly, or through one level of custom-property aliasing, and when a
 * `outline-color` or `--cinder-focus-ring-color` does, in any workspace's component or
 * application styling.
 */
const solidAsForeground = /(?<![\w-])color\s*:\s*var\(\s*--cinder-status-[a-z]+-solid\b/;

/** A custom property that is nothing but a `-solid` status token: `--x: var(--cinder-status-*-solid)`. */
export const solidAlias = /(--[\w-]+)\s*:\s*var\(\s*--cinder-status-[a-z]+-solid\s*[,)]/g;

/** The declarations that paint something a reader must see against its surface: text, icon, outline. */
export const foregroundDeclaration =
  /(?<![\w-])(?:color|outline-color|--cinder-focus-ring-color)\s*:\s*var\(\s*(--[\w-]+)(?![\w-])/g;

export function sourceFiles(root: string): string[] {
  const glob = new Bun.Glob(
    `${directoryGlob(workspaceParentDirectories)}/**/*.{css,svelte,ts,tsx,html}`,
  );
  const files: string[] = [];
  for (const file of glob.scanSync({ cwd: root, onlyFiles: true })) {
    if (/(^|\/)(node_modules|\.types|dist|build|test-output|\.svelte-kit)\//.test(file)) continue;
    if (/\.(test|spec)\.ts$|\/documentation\//.test(file)) continue;
    files.push(file);
  }
  return files;
}

/** A use may precede its alias or live in another file. Keep references until all aliases are known. */
export function scanForegroundSources(sources: Iterable<readonly [string, string]>) {
  const direct: string[] = [];
  const aliases = new Set<string>();
  const references: { name: string; diagnostic: string }[] = [];

  for (const [file, text] of sources) {
    for (const match of text.matchAll(solidAlias)) {
      if (match[1] !== undefined) aliases.add(match[1]);
    }
    text.split('\n').forEach((line, index) => {
      if (solidAsForeground.test(line)) direct.push(`${file}:${index + 1}: ${line.trim()}`);
      for (const match of line.matchAll(foregroundDeclaration)) {
        const name = match[1];
        if (name !== undefined)
          references.push({ name, diagnostic: `${file}:${index + 1}: ${line.trim()}` });
      }
    });
  }

  const indirect = references
    .filter(({ name }) => aliases.has(name))
    .map(({ diagnostic }) => diagnostic);
  return { direct, indirect };
}
