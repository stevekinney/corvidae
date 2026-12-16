/**
 * Guard against an end-to-end spec that expects a plain space before AM or PM.
 *
 * Interborough formats a time with a no-break space (U+00A0) between the digits and the meridiem,
 * through `keepMeridiemAttached`, so a line wrap can never strand "AM" or "PM" on its own line
 * (#1729). The browser's text has that character, and a literal with a plain U+0020 space there
 * may match nothing. Playwright's text matchers normalize whitespace, so a plain-space string passed
 * to `toContainText` or `getByText` usually still matches; a regular expression, an exact comparison
 * of `textContent` or an attribute value does not. Twenty-seven end-to-end specs failed that way in
 * nightly run 49715005260, and #1735 repaired them. This guard keeps the next spec from repeating
 * it, and reports every expected time so a spec always spells what Interborough renders, whichever
 * matcher it reaches.
 *
 * Text a spec types is not an expectation. A string or template literal passed directly to
 * `fill`, `type`, `pressSequentially` or `insertText` is input a person types with a plain space,
 * and is never reported.
 *
 * Definitions, all syntactic and file-local. The scan parses every `*.ts` file under
 * `applications/interborough/tests/e2e` and visits three kinds of literal:
 *
 *   - a string literal, or a template literal, read by its cooked text, so an escape such as
 *     ` ` is already the character it names and is accepted;
 *   - each span of a template literal with substitutions, read the same way;
 *   - a regular-expression literal, read by its source text, so `\s` and ` ` stay
 *     as written and are accepted, and `\d`, `\d+` or `\d{1,2}` count as a digit.
 *
 * A finding is a digit, then exactly one plain U+0020 space, then `AM` or `PM` in any case that is
 * not followed by a letter. `9 AMPS` and `5 pmd` are words and are not reported. Accepted forms:
 * ` `, a literal U+00A0 and, in a regular expression, `\s`. Comments are never literals, so a
 * comment that says `9:40 AM` is not reported. A finding is `file:line:column` of the literal's
 * first character. There is no allowlist: a literal that names a plain space on purpose is a
 * literal that cannot match what Interborough renders.
 *
 * Blind spots, documented rather than claimed as covered. The guard cannot see:
 *
 *   - a time built at run time, such as `${hour} AM` (the digit is in a substitution, outside the
 *     span) or `` `${digits}` + ' AM' `` or `['9', 'AM'].join(' ')`;
 *   - a string held in another file and imported, or a fixture the spec reads from disk;
 *   - a digit separated from the space by something other than a quantified `\d`, such as
 *     `[0-9]+ AM` or `(\d+) AM`, in a regular expression;
 *   - a spec outside `applications/interborough/tests/e2e`, and a non-`.ts` spec;
 *   - a plain space before a meridiem in text that is not a time, which is reported all the same.
 */

import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const root = join(import.meta.dir, '..');
const END_TO_END_DIRECTORY = 'applications/interborough/tests/e2e';
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'test-results', 'playwright-report']);

const FIX = 'use \\u00a0 or \\s before AM/PM';

// A digit, one plain space, AM or PM in any case, and no letter after it.
const PLAIN_SPACE_BEFORE_MERIDIEM = /\d [AaPp][Mm](?![A-Za-z])/;
// The same in a regular expression's source, where `\d`, `\d+`, `\d*`, `\d?` and `\d{1,2}` are digits.
const PLAIN_SPACE_BEFORE_MERIDIEM_IN_REGULAR_EXPRESSION =
  /(?:\d|\\d(?:[+*?]|\{\d+(?:,\d*)?\})?) [AaPp][Mm](?![A-Za-z])/;

export type MeridiemSpacingViolation = { line: number; column: number; text: string };

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

// Methods whose string argument is text typed into the page, not text expected from it.
const INPUT_METHODS = new Set(['fill', 'type', 'pressSequentially', 'insertText']);

function isTypedInput(node: ts.Node): boolean {
  const call = node.parent;
  return (
    (ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node)) &&
    call !== undefined &&
    ts.isCallExpression(call) &&
    call.arguments.includes(node as ts.Expression) &&
    ts.isPropertyAccessExpression(call.expression) &&
    INPUT_METHODS.has(call.expression.name.text)
  );
}

export function findMeridiemSpacingViolations(
  sourceFile: ts.SourceFile,
): MeridiemSpacingViolation[] {
  const violations: MeridiemSpacingViolation[] = [];

  function report(node: ts.Node, text: string): void {
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    violations.push({ line: line + 1, column: character + 1, text });
  }

  walk(sourceFile, (node) => {
    if (isTypedInput(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (PLAIN_SPACE_BEFORE_MERIDIEM.test(node.text)) report(node, node.getText(sourceFile));
    } else if (ts.isTemplateExpression(node)) {
      const spans = [node.head, ...node.templateSpans.map((span) => span.literal)];
      if (spans.some((span) => PLAIN_SPACE_BEFORE_MERIDIEM.test(span.text))) {
        report(node, node.getText(sourceFile));
      }
    } else if (ts.isRegularExpressionLiteral(node)) {
      if (PLAIN_SPACE_BEFORE_MERIDIEM_IN_REGULAR_EXPRESSION.test(node.text)) {
        report(node, node.text);
      }
    }
  });

  return violations;
}

export function collectEndToEndFiles(directory: string, paths: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      collectEndToEndFiles(path, paths);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      paths.push(path);
    }
  }
}

async function scan(): Promise<string[]> {
  const findings: string[] = [];
  const paths: string[] = [];
  collectEndToEndFiles(join(root, END_TO_END_DIRECTORY), paths);

  for (const path of paths.toSorted()) {
    const source = await Bun.file(path).text();
    if (!/[AaPp][Mm]/.test(source)) continue;
    const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    for (const violation of findMeridiemSpacingViolations(sourceFile)) {
      findings.push(
        `${relative(root, path)}:${violation.line}:${violation.column} — ${FIX} — ${violation.text}`,
      );
    }
  }

  return findings;
}

async function main(): Promise<void> {
  const findings = await scan();
  if (findings.length === 0) {
    process.stdout.write(
      'check-meridiem-spacing — OK (no plain space before AM or PM in end-to-end specs).\n',
    );
    return;
  }

  process.stderr.write(
    'check-meridiem-spacing — plain space before AM or PM in an end-to-end spec.\n' +
      'Interborough formats a time with a no-break space (U+00A0) before AM or PM\n' +
      '(`keepMeridiemAttached`), so a literal with a plain space matches nothing. Write the\n' +
      'character as \\u00a0 in a string, or \\s in a regular expression.\n\n',
  );
  for (const finding of findings) {
    process.stderr.write(`  ${finding}\n`);
  }
  process.exit(1);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error('check-meridiem-spacing failed:', error);
    process.exit(1);
  });
}
