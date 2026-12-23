import { expect, test } from 'bun:test';

test('the component imports the shared form-field stylesheet that lays the error row out', async () => {
  const source = await Bun.file(new URL('./textarea.svelte', import.meta.url)).text();
  expect(source).toContain(
    "import '@lostgradient/form-field/components/form-field/form-field.css';",
  );
});
