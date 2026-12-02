import { expect, test } from 'bun:test';

const packages = ['anthropic', 'gemini', 'openai', 'openrouter', 'typesafe'];

/** A line that begins a `test(` call, indented or not, which registers a Bun test. */
const registersCase = /^\s*test\s*\(/m;

test('an operative host file registers no case apart from its suite', async () => {
  for (const name of packages) {
    const path = new URL(
      `../../../packages/operative-${name}/src/workerd.integration.test.ts`,
      import.meta.url,
    );
    const source = await Bun.file(path).text();
    expect(source, name).not.toMatch(registersCase);
  }
});

test('the match catches a test call however it is indented or spaced', () => {
  expect("test('a', () => {});").toMatch(registersCase);
  expect("  test('a', () => {});").toMatch(registersCase);
  expect("\ttest ('a', () => {});").toMatch(registersCase);
  expect("import { test } from 'bun:test';\n\n  test('a', () => {});\n").toMatch(registersCase);
  expect("await runSuiteInWorkerd({ suite: 'x' });").not.toMatch(registersCase);
});
