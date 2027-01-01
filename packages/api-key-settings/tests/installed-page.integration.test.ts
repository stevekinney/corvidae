import { principalFromJwtClaims } from '@lostgradient/backchannel';
import { createApiKeys } from '@lostgradient/credentials/api-keys';
import { MemoryStorage } from '@lostgradient/storage';
import { sveltePlugin } from '@lostgradient/testing';
import { afterAll, expect, it } from 'bun:test';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { installFixture } from './installed-fixture.ts';

const fixture = await installFixture();
afterAll(async () => {
  await fixture.cleanup();
});

it('installs the public entries and exercises the page against durable credentials', async () => {
  using storage = new MemoryStorage();
  // The first key is used a month ago, so its row shows a full date, and the rotated key retires
  // tomorrow by the browser's clock.
  const day = 86_400_000;
  let clock = Date.now() - 30 * day;
  let cutoff = Date.now() + day;
  let writes = 0;
  let reads = 0;
  const diagnostics: string[] = [];
  const keys = createApiKeys({
    storage,
    now: () => clock,
    resolveAuthority: async ({ workspaceId, subject }) => ({
      workspaceId,
      subject,
      scopes: ['equipment:read'],
    }),
    authorizeManagement: async (actor: { workspace?: { workspaceId: string } }, request) =>
      actor.workspace?.workspaceId === request.workspaceId,
  });
  const installedPath = Bun.resolveSync(
    '@lostgradient/api-key-settings/backchannel',
    join(fixture.consumer, 'probe.ts'),
  );
  const installed = (await import(
    pathToFileURL(installedPath).href
  )) as typeof import('../src/backchannel.ts');
  expect(
    installed.apiKeyManagementOperations.map((operation) => operation.name).toSorted(),
  ).toEqual(['api.keys.issue', 'api.keys.list', 'api.keys.revoke', 'api.keys.rotate']);
  expect(installed.apiKeyManagementOperations.every((operation) => !operation.mcpExposable)).toBe(
    true,
  );
  const entry = join(fixture.consumer, 'headless.ts');
  await Bun.write(entry, "export * from '@lostgradient/api-key-settings/svelte';");
  const headless = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    metafile: true,
    plugins: [sveltePlugin({ generate: 'client' })],
  });
  expect(headless.success).toBe(true);
  expect(JSON.stringify(headless.metafile)).not.toContain('/cinder/');
  const headlessSource = await headless.outputs[0].text();
  for (const name of [
    'ApiKeySettingsProvider',
    'useApiKeysIssue',
    'useApiKeysList',
    'useApiKeysRotate',
    'useApiKeysRevoke',
  ])
    expect(headlessSource).toContain(name);
  const build = await Bun.build({
    entrypoints: [join(fixture.consumer, 'installed-client.ts')],
    outdir: join(fixture.consumer, 'dist'),
    target: 'browser',
    metafile: true,
    // With the page's own styles, as a host builds it, so its widths can be measured.
    plugins: [sveltePlugin({ generate: 'client', injectCss: true })],
  });
  expect(build.success).toBe(true);
  expect(
    Object.keys(build.metafile.inputs).filter((path) =>
      /storage|credential.verifier|api-keys\.ts|authentication/.test(path),
    ),
  ).toEqual([]);
  const outputs = new Map(build.outputs.map((output) => [basename(output.path), output]));
  const javascript = build.outputs.find((output) => output.kind === 'entry-point');
  if (!javascript) throw new Error('Missing browser entry');
  let handler: ReturnType<typeof installed.createApiKeyManagementHandler>;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/key-admin/jsonrpc') {
        const body = (await request.clone().json()) as { method: string };
        if (body.method === 'api.keys.list') reads++;
        else writes++;
        return handler(request);
      }
      if (url.pathname === '/read') {
        const identity = await keys.verify(request.headers.get('x-api-key') ?? '');
        return identity?.scopes.includes('equipment:read')
          ? Response.json({ equipment: ['pump'] })
          : new Response('Unauthorized', { status: 401 });
      }
      if (url.pathname === '/')
        return new Response(
          `<!doctype html><html><head>${build.outputs
            .filter((output) => output.path.endsWith('.css'))
            .map((output) => `<link rel="stylesheet" href="/${basename(output.path)}">`)
            .join(
              '',
            )}</head><body><div id="app"></div><script type="module" src="/${basename(javascript.path)}"></script></body></html>`,
          { headers: { 'content-type': 'text/html' } },
        );
      const output = outputs.get(url.pathname.slice(1));
      return output ? new Response(output) : new Response('Not found', { status: 404 });
    },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const principal = (workspaceId: string) => ({
      ...principalFromJwtClaims({ sub: 'manager' }),
      workspace: {
        version: 1 as const,
        workspaceId,
        actorId: 'manager',
        actorKind: 'user' as const,
        owner: 'owner',
        membershipRevision: '1',
        capabilities: ['workspace:use' as const, 'workspace:manage' as const],
      },
    });
    handler = installed.createApiKeyManagementHandler({
      host: {
        keys,
        currentManager: async () => true,
        targets: async () => [
          { subject: 'service', label: 'Repair shop', scopes: ['equipment:read'] },
        ],
        allowedActions: async (_actor, key) =>
          key.revokedAt !== undefined
            ? []
            : key.retiresAt !== undefined
              ? ['revoke']
              : ['rotate', 'revoke'],
        overlapCutoff: () => cutoff,
      },
      authenticateSession: async (request) => ({
        method: 'jwt',
        principal: principal(request.headers.get('cookie')?.includes('workspace=B') ? 'B' : 'A'),
      }),
      publicOrigin: server.url.origin,
      guardWrite: async (request) => request.headers.get('x-csrf-token') === 'valid',
    });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning')
        diagnostics.push(message.text());
    });
    page.on('pageerror', (error) => diagnostics.push(error.message));
    await page.goto(server.url.href);
    /** Nothing on the page is wider than the window, from a small phone to a desktop. */
    const expectNoSidewaysScroll = async () => {
      const size = page.viewportSize()!;
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect({ width, overflow }).toEqual({ width, overflow: 0 });
      }
      await page.setViewportSize(size);
    };
    const row = (state: string) => page.locator('.key-list > li').filter({ hasText: state });
    // A store with no keys draws the shared empty state alone: a heading above it would only
    // repeat it.
    const issued = page.getByRole('region', { name: 'Issued keys' });
    await issued
      .getByRole('heading', { level: 2, name: 'No keys yet' })
      .waitFor({ state: 'visible' });
    expect(await issued.locator('.cinder-empty-state').count()).toBe(1);
    expect(await page.getByText('Issued keys', { exact: true }).count()).toBe(0);
    expect(await issued.evaluate((section) => getComputedStyle(section).borderTopStyle)).toBe(
      'none',
    );
    await expectNoSidewaysScroll();
    const issue = async () => {
      await page.getByLabel('Label').fill('sync');
      await page.getByLabel('Target').selectOption('service');
      await page.getByLabel('equipment:read').check();
      await page.getByRole('button', { name: 'Issue key' }).click();
    };
    const newSecret = page.getByRole('region', { name: 'New API key: sync' }).locator('code');
    const secretText = () => newSecret.textContent();
    const inspect = async (secret: string) => {
      const state = await page.evaluate(() =>
        (window as typeof window & { inspectSettings: () => string }).inspectSettings(),
      );
      expect(state).not.toContain(secret);
      expect(JSON.stringify(diagnostics)).not.toContain(secret);
    };
    const read = async (secret: string) => {
      const response = await fetch(new URL('/read', server.url), {
        headers: { 'x-api-key': secret },
      });
      return response.status;
    };
    const call = async (method: string, params: object, cookie = 'workspace=A', csrf = 'valid') => {
      const response = await fetch(new URL('/key-admin/jsonrpc', server.url), {
        method: 'POST',
        headers: {
          origin: server.url.origin,
          cookie,
          'x-csrf-token': csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      return response;
    };
    await issue();
    await newSecret.waitFor();
    await expectNoSidewaysScroll();
    const first = await secretText();
    if (!first) throw new Error('Missing issued secret');
    expect(await read(first)).toBe(200);
    const listResponse = await call('api.keys.list', {}, 'workspace=A; session=other');
    const listText = await listResponse.text();
    expect(listText).not.toContain(first);
    const list = JSON.parse(listText) as { result: { keys: { id: string }[] } };
    const id = list.result.keys[0].id;
    await page.getByRole('button', { name: 'Close and discard the secret' }).click();
    await inspect(first);
    await page.reload();
    await page.getByRole('button', { name: 'Rotate' }).waitFor();
    // The read above used the key, so the reloaded row shows a time.
    const lastUse = (state: string) =>
      row(state).locator('.key-facts > div').filter({ hasText: 'Last used' });
    await lastUse('Active').filter({ hasNotText: 'Never' }).waitFor();
    // The full ID is one press away, and wraps in a narrow window.
    expect(await row('Active').innerText()).not.toContain(id);
    await page.getByLabel('Key ID of sync').click();
    await row('Active').getByText(id).waitFor();
    await expectNoSidewaysScroll();
    await inspect(first);
    await page.getByRole('button', { name: 'Rotate' }).click();
    const beforeRotate = writes;
    const rotateDialog = page.getByRole('dialog', { name: 'Rotate sync' });
    await rotateDialog.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    expect(writes).toBe(beforeRotate);
    await page.getByRole('button', { name: 'Rotate' }).click();
    await rotateDialog.getByRole('button', { name: 'Rotate key' }).click();
    await newSecret.waitFor();
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.matches('.key-secret'));
    expect(writes).toBe(beforeRotate + 1);
    const second = await secretText();
    if (!second) throw new Error('Missing replacement secret');
    const afterRotate = await call('api.keys.list', {});
    const afterRotateText = await afterRotate.text();
    expect(afterRotateText).not.toContain(first);
    expect(afterRotateText).not.toContain(second);
    const afterRotateBody = JSON.parse(afterRotateText) as {
      result: { keys: { id: string; retiresAt?: number }[] };
    };
    expect(afterRotateBody.result.keys.find((key) => key.id === id)?.retiresAt).toBe(cutoff);
    expect(afterRotateBody.result.keys).toHaveLength(2);
    await row('Retiring until').waitFor();
    await lastUse('Active').filter({ hasText: 'Never' }).waitFor();
    expect(await read(first)).toBe(200);
    expect(await read(second)).toBe(200);
    clock = cutoff;
    expect(await read(first)).toBe(401);
    expect(await read(second)).toBe(200);
    const otherList = await call('api.keys.list', {}, 'workspace=B');
    const otherText = await otherList.text();
    expect(otherText).not.toContain(first);
    expect(otherText).not.toContain(second);
    expect(JSON.parse(otherText).result.keys).toEqual([]);
    for (const method of ['api.keys.rotate', 'api.keys.revoke']) {
      const denied = await call(method, { id }, 'workspace=B');
      expect(await denied.json()).toMatchObject({ error: { data: { weftCode: 'Forbidden' } } });
    }
    const deniedIssue = await call('api.keys.issue', {
      label: 'bad',
      subject: 'service',
      scopes: ['equipment:write'],
    });
    expect(await deniedIssue.json()).toMatchObject({ error: { data: { weftCode: 'Forbidden' } } });
    for (const method of ['api.keys.issue', 'api.keys.rotate', 'api.keys.revoke']) {
      const denied = await call(method, {}, 'workspace=A', 'bad');
      expect(denied.status).toBe(403);
    }
    await page.getByRole('button', { name: 'Change authority' }).click();
    await inspect(first);
    await inspect(second);
    await page.getByRole('button', { name: 'Change authority' }).click();
    const revokeButton = row('Active').getByRole('button', { name: 'Revoke' });
    await revokeButton.click();
    await page
      .getByRole('dialog', { name: 'Revoke sync' })
      .getByRole('button', { name: 'Cancel' })
      .click();
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    expect(await read(second)).toBe(200);
    await revokeButton.click();
    await page
      .getByRole('dialog', { name: 'Revoke sync' })
      .getByRole('button', { name: 'Revoke key' })
      .click();
    await page.locator('dialog[open]').waitFor({ state: 'detached' });
    await revokeButton.waitFor({ state: 'detached' });
    expect(await read(second)).toBe(401);
    const finalResponse = await call('api.keys.list', {});
    const finalList = await finalResponse.text();
    expect(finalList).not.toContain(first);
    expect(finalList).not.toContain(second);
    const beforeWrites = writes;
    const beforeReads = reads;
    await row('Revoked').waitFor();
    const beforeRows = await page.locator('.key-list > li').count();
    await page.evaluate(() =>
      (
        window as typeof window & { loseNextSettingsResponse: () => void }
      ).loseNextSettingsResponse(),
    );
    await issue();
    await page
      .getByText('“sync” may or may not have been issued. Check the list before you try again.')
      .waitFor();
    await page.locator('.key-list > li').nth(beforeRows).waitFor();
    expect(writes).toBe(beforeWrites + 1);
    expect(reads).toBe(beforeReads + 1);
    await inspect(first);
    await inspect(second);

    // Beside a name that wraps, on an active and a retiring key, the row's buttons keep the height
    // they have beside a short one.
    cutoff = clock + day;
    const long = 'Weekly inventory report for the accounts team at north depot';
    const added = await call('api.keys.issue', {
      label: long,
      subject: 'service',
      scopes: ['equipment:read'],
    });
    const { result } = (await added.json()) as { result: { id: string } };
    await call('api.keys.rotate', { id: result.id });
    await page.reload();
    await page
      .getByRole('button', { name: `Revoke ${long}` })
      .nth(1)
      .waitFor();
    for (const width of [320, 390, 640, 768, 1024, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const heights = await page
        .locator('.key-actions button')
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
      expect(heights.length).toBeGreaterThan(3);
      expect({ width, heights: [...new Set(heights)] }).toEqual({ width, heights: [heights[0]!] });
      expect(heights[0]).toBeLessThan(40);
    }
  } finally {
    await browser?.close();
    await server.stop(true);
  }
});
