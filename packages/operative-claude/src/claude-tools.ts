/**
 * The five file tools: which calls stay inside the named directory, and what a person is shown
 * before a change.
 *
 * @module claude-tools
 */

import { lstatSync, realpathSync } from 'node:fs';
import { relative } from 'node:path';

import { isConfinedPattern, resolveWithin } from './claude-paths';
import { fieldOf, recordOf, textOf } from './unknown-values';
import { visible } from './visible-text';

/**
 * The input fields each tool has in SDK 0.3.358. A call with any other is refused: it would reach
 * the tool without a person or this package having read it.
 */
const inputFields: Readonly<Record<ClaudeTool, ReadonlySet<string>>> = {
  Read: new Set(['file_path', 'offset', 'limit', 'pages', 'allow_large']),
  Glob: new Set(['pattern', 'path']),
  Grep: new Set([
    ...['pattern', 'path', 'glob', 'output_mode', 'type', 'head_limit', 'offset', 'multiline'],
    ...['-A', '-B', '-C', '-n', '-i', '-o', 'context'],
  ]),
  Edit: new Set(['file_path', 'old_string', 'new_string', 'replace_all']),
  Write: new Set(['file_path', 'content']),
};

/** A built-in file tool a host may grant. */
export type ClaudeTool = 'Read' | 'Glob' | 'Grep' | 'Edit' | 'Write';

export const claudeTools: readonly string[] = ['Read', 'Glob', 'Grep', 'Edit', 'Write'];

/** What a person approves: one file, and the hunk the tool's input describes. */
interface ClaudeChange {
  /** The file the change lands in, after links. */
  readonly target: string;
  /** Which file it was when this was built: a swapped file is a different identity. */
  readonly identity: string;
  /** The path relative to the directory. */
  readonly path: string;
  readonly diff: string;
  readonly prompt: string;
}

/** A call that may run: a change still needs a person's approval. */
export type InspectedCall =
  { readonly kind: 'read' } | { readonly kind: 'change'; readonly change: ClaudeChange };

/** What an existing file is, or `absent`. `undefined` for a directory or a hard-linked file. */
function identityOf(target: string): string | undefined {
  try {
    const found = lstatSync(target);
    // A second name for the same file could be outside the directory, and a write changes both.
    if (!found.isFile() || found.nlink > 1) return undefined;
    return `${found.dev}:${found.ino}`;
  } catch (error) {
    return Reflect.get(Object(error), 'code') === 'ENOENT' ? 'absent' : undefined;
  }
}

function lines(text: string): readonly string[] {
  return text === '' ? [] : text.split('\n');
}

/** The hunk form: the numbers count the shown lines and are not file positions. */
function hunk(removed: readonly string[], added: readonly string[]): string {
  return [
    `@@ -${removed.length === 0 ? 0 : 1},${removed.length} +1,${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join('\n');
}

function changeOf(root: string, tool: 'Edit' | 'Write', input: unknown): ClaudeChange | undefined {
  const file = textOf(input, 'file_path');
  if (file === undefined) return undefined;
  const target = resolveWithin(root, file);
  if (target === undefined || target === root) return undefined;
  const identity = identityOf(target);
  if (identity === undefined) return undefined;
  const path = visible(relative(root, target));

  let diff: string;
  let everywhere = false;
  if (tool === 'Edit') {
    const before = textOf(input, 'old_string');
    const after = textOf(input, 'new_string');
    const all = fieldOf(input, 'replace_all');
    if (before === undefined || after === undefined) return undefined;
    if (all !== undefined && typeof all !== 'boolean') return undefined;
    everywhere = all === true;
    diff = hunk(lines(before), lines(after));
  } else {
    const content = textOf(input, 'content');
    if (content === undefined) return undefined;
    diff = hunk([], lines(content));
  }
  const prompt = `Claude Agent asks to ${tool === 'Edit' ? 'edit' : 'write'} ${path}${everywhere ? ' (every occurrence)' : ''}`;
  return { target, identity, path, diff: visible(diff), prompt };
}

/** Whether a search names only places inside the directory. */
function isConfinedSearch(root: string, tool: 'Glob' | 'Grep', input: unknown): boolean {
  const pattern = textOf(input, 'pattern');
  if (pattern === undefined) return false;
  const named = fieldOf(input, 'path');
  let base = root;
  if (named !== undefined) {
    if (typeof named !== 'string') return false;
    const found = resolveWithin(root, named);
    if (found === undefined) return false;
    base = found;
  }
  // A Grep pattern is a regular expression over content; only its file filter names files.
  if (tool === 'Glob') return isConfinedPattern(root, base, pattern);
  const filter = fieldOf(input, 'glob');
  if (filter === undefined) return true;
  return typeof filter === 'string' && isConfinedPattern(root, base, filter);
}

/** Whether the named directory is still where it was when the runner was made. */
function isSameDirectory(directory: string, root: string): boolean {
  try {
    return realpathSync.native(directory) === root;
  } catch {
    return false;
  }
}

/**
 * Judges one tool call by its input alone: the tool is granted, the input can be read, and every
 * path it names is inside the directory. `undefined` refuses it.
 */
export function inspectToolCall(
  configuration: {
    readonly directory: string;
    readonly root: string;
    readonly tools: readonly ClaudeTool[];
  },
  name: unknown,
  input: unknown,
): InspectedCall | undefined {
  const { directory, root, tools } = configuration;
  const tool = tools.find((granted) => granted === name);
  const record = recordOf(input);
  if (tool === undefined || record === undefined) return undefined;
  if (!Object.keys(record).every((field) => inputFields[tool].has(field))) return undefined;
  if (!isSameDirectory(directory, root)) return undefined;
  if (tool === 'Edit' || tool === 'Write') {
    const change = changeOf(root, tool, input);
    return change === undefined ? undefined : { kind: 'change', change };
  }
  if (tool === 'Read') {
    const file = textOf(input, 'file_path');
    return file !== undefined && resolveWithin(root, file) !== undefined
      ? { kind: 'read' }
      : undefined;
  }
  return isConfinedSearch(root, tool, input) ? { kind: 'read' } : undefined;
}
