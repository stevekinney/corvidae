import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceParentDirectories } from './workspace-directories.ts';

// Tooling tests under `scripts/` quote render calls inside string literals.
const ignoredPathSegment =
  /^(?:node_modules|dist|build|coverage|scripts|\.turbo|\.svelte-kit|\.bun)$/;

/**
 * A server render compiles its source in a `Bun.build` subprocess before it
 * renders. The compile takes seconds on a loaded host, while the render takes
 * milliseconds, so a test that compiles inside its body fails bun's 5000ms
 * per-test limit under load and passes otherwise. `beforeAll` does not help:
 * bun applies the same timeout to hooks.
 *
 * Every test file therefore awaits `prepareSvelteServerSource`, or the explicit-source
 * array form of `prepareSvelteServerSources` (or, for the
 * build-flag check, `prepareBuildFlagHydrationSafety`) at module scope, where
 * no timeout applies. The shared renderer caches that compilation, so the
 * calls inside tests only render.
 *
 * This check is textual. Each rendered source must be a named constant with a
 * matching prepare call in the same file, unless the render itself sits at
 * module scope (an unindented line). It does not compare export conditions:
 * a render under non-default conditions needs a prepare under those same
 * conditions, which review has to confirm.
 */
const renderCalls = [
  { pattern: /\b(renderSvelteOnServer|importSvelteOnServer)\(\s*([^,)]+)/g, argument: 2 },
  { pattern: /\b(renderThenHydrate)\(\s*[^,]+,\s*([^,)]+)/g, argument: 2 },
  { pattern: /\b(checkBuildFlagHydrationSafety)\(\s*([^,)]+)/g, argument: 2 },
] as const;

const identifier = /^[A-Za-z_$][\w$]*$/;

function escapeForPattern(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPrepared(source: string, helper: string, argument: string): boolean {
  const preparers =
    helper === 'checkBuildFlagHydrationSafety'
      ? 'prepareBuildFlagHydrationSafety'
      : '(?:prepareSvelteServerSource|prepareBuildFlagHydrationSafety)';
  if (new RegExp(`\\b${preparers}\\(\\s*${escapeForPattern(argument)}\\b`).test(source)) {
    return true;
  }
  if (helper === 'checkBuildFlagHydrationSafety') return false;
  for (const [, argumentsList = ''] of source.matchAll(
    /\bprepareSvelteServerSources\(\s*\[([^\][]*)\]/g,
  )) {
    if (argumentsList.split(',').some((entry) => entry.trim() === argument)) return true;
  }
  return false;
}

function isModuleScope(lines: readonly string[], line: number): boolean {
  return !/^\s/.test(lines[line - 1] ?? '');
}

export function unpreparedServerRenders(source: string): string[] {
  let lines: string[] | undefined;
  const problems: { line: number; message: string }[] = [];
  for (const { pattern, argument: group } of renderCalls) {
    for (const match of source.matchAll(pattern)) {
      const helper = match[1] ?? '';
      const argument = (match[group] ?? '').trim();
      const line = source.slice(0, match.index).split('\n').length;
      lines ??= source.split('\n');
      if (isModuleScope(lines, line)) continue;
      if (!identifier.test(argument)) {
        problems.push({ line, message: `${helper} source must be a module-scope constant` });
      } else if (!isPrepared(source, helper, argument)) {
        problems.push({ line, message: `${helper}(${argument}) has no module-scope prepare` });
      }
    }
  }
  return problems
    .toSorted((left, right) => left.line - right.line)
    .map(({ line, message }) => `line ${line}: ${message}`);
}

export function testFiles(directory: string): string[] {
  const files: string[] = [];
  function visit(path: string): void {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (ignoredPathSegment.test(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && entry.name.endsWith('.test.ts')) files.push(child);
    }
  }
  for (const parent of workspaceParentDirectories) {
    const path = join(directory, parent);
    if (existsSync(path)) visit(path);
  }
  return files;
}
