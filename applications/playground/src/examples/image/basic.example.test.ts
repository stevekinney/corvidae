import { expect, test } from 'bun:test';

import { readFileSync } from 'node:fs';

// Cinder's examples for Image, as its `metadata` task copies them to `.metadata/image/examples.json`.
const imageExamples = JSON.parse(
  readFileSync(Bun.resolveSync('@lostgradient/cinder/image/examples', import.meta.dir), 'utf8'),
) as { examples: Array<{ id: string; code: string }> };

const authoredSource = await Bun.file(new URL('./basic.example.svelte', import.meta.url)).text();

test('the committed examples artifact matches the authored example', () => {
  const [basic] = imageExamples.examples;
  const authoredBody = authoredSource.replace(
    /^<script lang="ts" module>[\s\S]*?<\/script>\n\n/,
    '',
  );
  expect(authoredBody).not.toBe(authoredSource);
  expect(basic?.id).toBe('basic');
  expect(basic?.code).toBe(authoredBody);
});
