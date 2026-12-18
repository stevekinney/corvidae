import { expect, test } from 'bun:test';

test('the sidecar imports the shared form-field stylesheet that lays the error row out', async () => {
  const css = await Bun.file(new URL('./textarea.css', import.meta.url)).text();
  expect(css).toContain("@import '@lostgradient/form-field/components/form-field/form-field.css';");
});
