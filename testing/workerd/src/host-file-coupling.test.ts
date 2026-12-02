import { expect, test } from 'bun:test';

const packages = ['anthropic', 'gemini', 'openai', 'openrouter', 'typesafe'];

test('an operative host file registers no case apart from its suite', async () => {
  for (const name of packages) {
    const path = new URL(
      `../../../packages/operative-${name}/src/workerd.integration.test.ts`,
      import.meta.url,
    );
    const source = await Bun.file(path).text();
    expect(source, name).not.toMatch(/^test\(/m);
  }
});
