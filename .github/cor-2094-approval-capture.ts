import assert from 'node:assert/strict';
import { join } from 'node:path';

const [directory, sha] = Bun.argv.slice(2);
assert.ok(directory && sha);
const { chromium } = await import(Bun.resolveSync('@playwright/test', process.cwd()));
const server = Bun.spawn(['bun', 'applications/playground/scripts/serve-static-export.ts', '--port', '54232'], {
  stdout: 'pipe',
  stderr: 'inherit',
});
try {
  const ready = await server.stdout.getReader().read();
  assert.match(new TextDecoder().decode(ready.value), /serve-static-export.*54232/);
  const browser = await chromium.launch();
  try {
    const captures: string[] = [];
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const width of [320, 375, 1280, 1920]) {
        const page = await browser.newPage({ colorScheme, viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
        try {
          const errors: string[] = [];
          page.on('pageerror', (error: Error) => errors.push(error.message));
          page.on('console', (message: { type(): string; text(): string }) => {
            if (message.type() === 'error') errors.push(message.text());
          });
          const response = await page.goto(`http://127.0.0.1:54232/page/approval-group?theme=${colorScheme}`);
          assert.ok(response?.ok(), 'ApprovalGroup documentation page did not load');
          const group = page.locator('.cinder-approval-group').filter({ hasText: 'Share the weekly report?' }).first();
          await group.getByRole('heading', { name: '2 approvals waiting', exact: true }).waitFor();
          await group.getByRole('heading', { name: 'Archive the previous summary?', exact: true }).waitFor();
          await group.getByRole('heading', { name: 'Share the weekly report?', exact: true }).waitFor();
          assert.equal(await group.getByRole('button', { name: 'Deny', exact: true }).count(), 2);
          await page.evaluate(async () => { await document.fonts.ready; });
          const name = `${colorScheme}-${width}.png`;
          await group.screenshot({ path: join(directory, name), animations: 'disabled' });
          assert.deepEqual(errors, []);
          captures.push(name);
        } finally {
          await page.close();
        }
      }
    }
    await Bun.write(join(directory, 'receipt.json'), JSON.stringify({ sha, captures }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
  await server.exited;
}
