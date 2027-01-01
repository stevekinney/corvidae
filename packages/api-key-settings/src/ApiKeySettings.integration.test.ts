import { setupHappyDom, sveltePlugin, waitUntil } from '@lostgradient/testing';
import { afterEach, describe, expect, it } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { ListedKey } from './key-presentation.ts';

setupHappyDom();
const build = await Bun.build({
  entrypoints: [fileURLToPath(new URL('../tests/fixture/browser-driver.ts', import.meta.url))],
  target: 'browser',
  plugins: [sveltePlugin({ generate: 'client' })],
});
const driver = (await import(
  `data:text/javascript;base64,${Buffer.from(await build.outputs[0].text()).toString('base64')}`
)) as typeof import('../tests/fixture/browser-driver.ts');

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Mounts a fixture and finds things on it the way a person names them. */
function stage(mount: (target: HTMLElement) => Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.append(target);
  const component = mount(target);
  cleanups.push(async () => {
    await driver.unmount(component);
    target.remove();
  });
  const text = () => target.textContent?.replace(/\s+/g, ' ') ?? '';
  const buttons = (label: string) =>
    [...target.querySelectorAll<HTMLElement>('button, summary')].filter(
      (item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label,
    );
  const button = (label: string) => {
    const [found] = buttons(label);
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  };
  const click = (label: string) => {
    button(label).click();
    driver.flushSync();
  };
  const submit = () => {
    target
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    driver.flushSync();
  };
  const name = (label: string) => {
    const input = target.querySelector<HTMLInputElement>('#api-key-label')!;
    input.value = label;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    driver.flushSync();
  };
  const permit = (scope: string) => {
    const box = [...target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.labels?.[0]?.textContent?.trim() === scope,
    );
    if (!box) throw new Error(`Missing permission ${scope}`);
    if (!box.checked) box.click();
    driver.flushSync();
  };
  const row = (label: string) =>
    [...target.querySelectorAll<HTMLElement>('.key-list > li')].find(
      (item) => item.querySelector('.key-label')?.textContent === label,
    );
  /** The facts of a row by their names, read from its description list. */
  const facts = (label: string) =>
    Object.fromEntries(
      [...(row(label)?.querySelectorAll('dl > div') ?? [])].map((entry) => [
        entry.querySelector('dt')?.textContent?.trim(),
        entry.querySelector('dd')?.textContent?.replace(/\s+/g, ' ').trim(),
      ]),
    );
  const panel = () => target.querySelector<HTMLElement>('section[aria-label^="New API key"]');
  const ready = () => waitUntil(() => target.querySelector('form') !== null);
  /** Presses a row's button and then the one in the question it asks. */
  const confirm = async (action: 'Rotate' | 'Revoke', label: string) => {
    click(`${action} ${label}`);
    await waitUntil(() => buttons(`${action} key`).length > 0);
    click(`${action} key`);
  };
  return {
    target,
    text,
    buttons,
    button,
    click,
    confirm,
    submit,
    name,
    permit,
    row,
    facts,
    panel,
    ready,
  };
}

const hour = 3_600_000;
const secret = 'not-a-real-secret';
const key = (values: Partial<ListedKey>): ListedKey => ({
  id: `id-of-${values.label}`,
  label: 'sync',
  subject: 'svc_7f',
  workspaceId: 'A',
  scopes: ['read'],
  actions: ['rotate', 'revoke'],
  ...values,
});
const refusal = () =>
  Object.assign(new Error('Forbidden'), { data: { reason: 'Forbidden', weftCode: 'Forbidden' } });

/** The page over a small server held in memory. `answers` replaces one operation's answer. */
function page(
  keys: ListedKey[],
  answers: Record<string, () => unknown> = {},
  targets: { subject: string; label?: string; scopes: string[] }[] = [
    { subject: 'svc_7f', label: 'Repair shop', scopes: ['read', 'write'] },
  ],
) {
  const calls: { operation: string; input: unknown }[] = [];
  const fixture = stage((target) =>
    driver.mountPage(target, async (operation, input) => {
      calls.push({ operation, input });
      const answer = answers[operation];
      if (answer) return answer();
      if (operation === 'api.keys.list') return { keys: [...keys], targets };
      const { id, label } = input as { id?: string; label?: string };
      const old = keys.find((entry) => entry.id === id);
      if (operation === 'api.keys.revoke') {
        keys = keys.map((entry) =>
          entry === old ? { ...entry, revokedAt: Date.now(), actions: [] } : entry,
        );
        return { id, revoked: true };
      }
      keys = [...keys, key({ id: 'new-id', label: label ?? old?.label ?? '' })];
      return { id: 'new-id', secret, ...(old ? { retiresAt: Date.now() + hour } : {}) };
    }),
  );
  const sent = (operation: string) => calls.filter((call) => call.operation === operation);
  return { ...fixture, calls, sent, answers };
}

describe('the list', () => {
  it('says in words whether each key works', async () => {
    const now = Date.now();
    const { ready, row, facts } = page([
      key({ label: 'works' }),
      key({ label: 'retiring', retiresAt: now + hour }),
      key({ label: 'expired', expiresAt: now - hour }),
      key({ label: 'replaced', retiresAt: now - hour }),
      key({ label: 'revoked', revokedAt: now - hour }),
    ]);
    await ready();
    const state = (label: string) =>
      row(label)?.querySelector('.key-state')?.textContent?.replace(/\s+/g, ' ').trim();
    expect(state('works')).toBe('Active');
    expect(state('retiring')).toMatch(/^Retiring until .*\d/);
    expect(state('expired')).toBe('Expired');
    expect(state('replaced')).toBe('Expired');
    expect(state('revoked')).toMatch(/^Revoked .*\d/);
    expect(facts('works')['Expires']).toBe('Never');
    expect(facts('expired')['Expires']).toMatch(/\d/);
  });

  it('changes the word when a key ends while the page is open', async () => {
    const { ready, row } = page([key({ label: 'brief', expiresAt: Date.now() + 300 })]);
    await ready();
    await waitUntil(() => row('brief')?.textContent?.includes('Expired') ?? false);
  });

  it('leads with the label, names each fact and keeps the full ID out of the row', async () => {
    const id = 'a1'.repeat(32);
    const { ready, row, facts, text, target, click } = page([
      key({ id, label: 'sync', scopes: ['read', 'write'], lastUsedAt: Date.now() - hour }),
      key({ label: 'old', scopes: [] }),
    ]);
    await ready();
    expect(target.querySelector('.key-issued h2')?.textContent?.trim()).toBe('Issued keys');
    expect(row('sync')?.textContent?.trim().startsWith('sync')).toBe(true);
    expect(facts('sync')).toMatchObject({
      Permissions: 'read write',
      Target: 'Repair shop',
      Expires: 'Never',
    });
    expect(facts('sync')['Last used']).toBe('1 h ago');
    expect(facts('old')).toMatchObject({ Permissions: 'None', 'Last used': 'Never' });
    expect(text()).not.toContain(id);
    expect(text()).not.toContain('svc_7f');
    click('Key ID of sync');
    await waitUntil(() => row('sync')?.textContent?.includes(id) ?? false);
  });

  it('shows what a host or a stored key repeats once, and can still end such a key', async () => {
    const repeated = key({ label: 'sync', scopes: ['read', 'write', 'read'] });
    const shop = { subject: 'svc_7f', label: 'Repair shop', scopes: ['read', 'read', 'write'] };
    const { ready, facts, target, confirm, sent, row } = page([repeated, { ...repeated }], {}, [
      shop,
      { ...shop, label: 'Repair shop again' },
    ]);
    await ready();
    expect(target.querySelectorAll('.key-list > li')).toHaveLength(1);
    expect(facts('sync')).toMatchObject({ Permissions: 'read write', Target: 'Repair shop' });
    expect(target.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(target.querySelector('select')?.options).toHaveLength(1);
    await confirm('Revoke', 'sync');
    await waitUntil(() => row('sync')?.textContent?.includes('Revoked') ?? false);
    expect(sent('api.keys.revoke')).toHaveLength(1);
  });

  it('leaves out a target without a subject and shows the rest', async () => {
    const { ready, target, row } = page([key({ label: 'sync' })], {}, [
      { subject: '', label: 'Nothing', scopes: ['read'] },
      { subject: 'svc_7f', label: 'Repair shop', scopes: ['read'] },
      { subject: 'svc_80', label: 'Depot', scopes: ['read'] },
    ]);
    await ready();
    expect(row('sync')).toBeDefined();
    const options = [...target.querySelector('select')!.options];
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      'Choose a target',
      'Repair shop',
      'Depot',
    ]);
  });

  it('says once when a retiring key ends, and offers Rotate only for an active key', async () => {
    const retiresAt = Date.now() + hour;
    const { ready, row, facts, buttons } = page([
      key({ label: 'works' }),
      key({ label: 'retiring', retiresAt }),
      key({ label: 'expired', expiresAt: 1 }),
    ]);
    await ready();
    expect(row('retiring')?.querySelectorAll('.key-state time')).toHaveLength(1);
    expect(facts('retiring')).not.toHaveProperty('Expires');
    expect(facts('works')).toHaveProperty('Expires');
    expect(buttons('Rotate works')).toHaveLength(1);
    expect(buttons('Rotate retiring')).toHaveLength(0);
    expect(buttons('Rotate expired')).toHaveLength(0);
    expect(buttons('Revoke expired')).toHaveLength(1);
  });
});

describe('a list that isn’t there yet', () => {
  it('is announced and drawn as a list while it loads', async () => {
    let answer: (() => void) | undefined;
    const { ready, target } = page([key({ label: 'sync' })], {
      'api.keys.list': () =>
        new Promise((resolve) => {
          answer = () => resolve({ keys: [], targets: [] });
        }),
    });
    const announced = () =>
      [...target.querySelectorAll('[role="status"]')].map((item) => item.textContent?.trim());
    await waitUntil(() => answer !== undefined && announced().includes('Loading API keys'));
    expect(target.querySelectorAll('.key-loading .key-row')).toHaveLength(3);
    answer?.();
    await ready();
    expect(announced()).not.toContain('Loading API keys');
  });

  it('takes focus once it loads after "Try again", and "Try again" keeps it until then', async () => {
    const fail = () => {
      throw new Error('Connection interrupted');
    };
    const fixture = page([key({ label: 'sync' })], { 'api.keys.list': fail });
    const { target, buttons, button, click, ready, answers, sent } = fixture;
    await waitUntil(() => buttons('Try again').length > 0);
    // Not focused first: Safari leaves a clicked button without focus.
    click('Try again');
    await waitUntil(
      () =>
        sent('api.keys.list').length === 2 &&
        buttons('Try again').length > 0 &&
        document.activeElement === button('Try again'),
    );
    delete answers['api.keys.list'];
    click('Try again');
    await ready();
    await waitUntil(() => document.activeElement === target.querySelector('.key-issued'));
  });
});

describe('issuing a key', () => {
  it('offers targets by label, and refuses a key with no permission with a reason', async () => {
    const { ready, target, name, submit, permit, text, sent, panel } = page([], {}, [
      { subject: 'svc_7f', label: 'Repair shop', scopes: ['read'] },
      { subject: 'svc_80', scopes: ['read'] },
    ]);
    await ready();
    const select = target.querySelector('select')!;
    expect([...select.options].map((option) => option.textContent?.trim())).toEqual([
      'Choose a target',
      'Repair shop',
      'svc_80',
    ]);
    select.value = 'svc_7f';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    name('sync');
    submit();
    expect(text()).toContain('Choose at least one permission.');
    expect(sent('api.keys.issue')).toHaveLength(0);
    permit('read');
    expect(text()).not.toContain('Choose at least one permission.');
    submit();
    await waitUntil(() => panel() !== null);
    expect(sent('api.keys.issue')[0]?.input).toEqual({
      label: 'sync',
      subject: 'svc_7f',
      scopes: ['read'],
    });
  });

  it('shows the secret in a panel that names the key, until it is closed', async () => {
    const copied: string[] = [];
    let mayCopy = false;
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          if (!mayCopy) throw new DOMException('Denied', 'NotAllowedError');
          copied.push(value);
        },
      },
    });
    cleanups.push(async () => {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    });
    const { ready, target, name, submit, permit, panel, click, button, row, sent } = page([
      key({ label: 'other' }),
    ]);
    await ready();
    name('sync');
    permit('read');
    submit();
    await waitUntil(() => panel() !== null && document.activeElement === panel());
    expect(panel()?.querySelector('h2')?.textContent?.trim()).toBe('New API key: sync');
    expect(panel()?.querySelector('code')?.textContent).toBe(secret);

    click('Copy secret');
    await waitUntil(() => panel()?.textContent?.includes('wasn’t copied') ?? false);
    expect(panel()?.querySelector('[data-cinder-copied]')).toBeNull();
    mayCopy = true;
    click('Copy secret');
    await waitUntil(() => panel()?.querySelector('[data-cinder-copied]') !== null);
    expect(copied).toEqual([secret]);
    expect(panel()?.textContent).not.toContain('wasn’t copied');

    const reason = (label: string) => {
      const control = button(label);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      const described = target.querySelector(`#${control.getAttribute('aria-describedby')}`);
      return described?.textContent?.trim();
    };
    expect(reason('Issue key')).toBe('To issue another key, close the new secret above first.');
    expect(reason('Rotate other')).toBe('To rotate a key, close the new secret above first.');
    click('Rotate other');
    submit();
    expect(sent('api.keys.rotate')).toHaveLength(0);
    expect(sent('api.keys.issue')).toHaveLength(1);

    await waitUntil(() => row('sync') !== undefined);
    click('Close and discard the secret');
    await waitUntil(() => document.activeElement === row('sync'));
    expect(panel()).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(secret);
    expect(button('Issue key').hasAttribute('aria-disabled')).toBe(false);
    expect(button('Issue key').hasAttribute('aria-describedby')).toBe(false);
  });

  it('says after a rotation how long the old key works', async () => {
    const { ready, confirm, panel } = page([key({ label: 'sync' })]);
    await ready();
    await confirm('Rotate', 'sync');
    await waitUntil(() => panel() !== null);
    expect(panel()?.textContent?.replace(/\s+/g, ' ')).toMatch(/The old key works until .*\d/);
  });
});

it('asks before it rotates: Cancel sends nothing, and the press in the dialog sends once', async () => {
  const { ready, click, button, buttons, text, sent, panel } = page([key({ label: 'sync' })]);
  await ready();
  click('Rotate sync');
  await waitUntil(() => buttons('Rotate key').length > 0);
  expect(text()).toContain(
    'You’ll get a new secret. The old key stops working soon after, and you can’t undo this.',
  );
  expect(button('Rotate key').className).not.toContain('danger');
  click('Cancel');
  await waitUntil(() => buttons('Rotate key').length === 0);
  expect(sent('api.keys.rotate')).toHaveLength(0);

  click('Rotate sync');
  await waitUntil(() => buttons('Rotate key').length > 0);
  const press = button('Rotate key');
  press.click();
  press.click();
  await waitUntil(() => document.activeElement === panel() && panel() !== null);
  // The dialog gives focus back when it has gone, and the panel keeps it.
  await waitUntil(() => buttons('Rotate key').length === 0);
  expect(document.activeElement).toBe(panel());
  expect(sent('api.keys.rotate')).toHaveLength(1);
});

it('asks about ending a key that no longer works in words that are true of it', async () => {
  const { ready, click, text } = page([key({ label: 'sync', expiresAt: 1 })]);
  await ready();
  click('Revoke sync');
  await waitUntil(() => text().includes('This key no longer works.'));
  expect(text()).not.toContain('stops working');
});

it('asks about the right key when two share a name', async () => {
  const { ready, buttons, text, click } = page([
    key({ id: 'old', label: 'sync', retiresAt: Date.now() + hour }),
    key({ id: 'new', label: 'sync' }),
    key({ label: 'other' }),
  ]);
  await ready();
  buttons('Revoke sync')[0]?.click();
  await waitUntil(() => text().includes('This one is retiring.'));
  click('Cancel');
  buttons('Revoke sync')[1]?.click();
  await waitUntil(() => text().includes('This one is active.'));
  click('Cancel');
  click('Revoke other');
  await waitUntil(() => text().includes('Whatever uses this key'));
  expect(text()).not.toContain('More than one key');
});

describe('a refusal', () => {
  const refuse = () => {
    throw refusal();
  };

  it('is said in a sentence beside what was refused', async () => {
    const fixture = page([key({ label: 'sync' })], {
      'api.keys.issue': refuse,
      'api.keys.rotate': refuse,
      'api.keys.revoke': refuse,
    });
    const { ready, name, permit, submit, confirm, target, row } = fixture;
    await ready();
    name('another');
    permit('read');
    submit();
    await waitUntil(
      () =>
        target.querySelector('form')?.textContent?.includes('not allowed to issue this key') ??
        false,
    );
    await confirm('Rotate', 'sync');
    await waitUntil(
      () => row('sync')?.textContent?.includes('not allowed to rotate this key') ?? false,
    );
    await confirm('Revoke', 'sync');
    await waitUntil(
      () => row('sync')?.textContent?.includes('not allowed to revoke this key') ?? false,
    );
  });

  it('of the list leaves no key, target or form on the page', async () => {
    const fixture = page([key({ label: 'sync' })]);
    await fixture.ready();
    fixture.answers['api.keys.revoke'] = refuse;
    fixture.answers['api.keys.list'] = refuse;
    await fixture.confirm('Revoke', 'sync');
    await waitUntil(() => fixture.text().includes('You can’t manage API keys'));
    expect(fixture.target.querySelector('form')).toBeNull();
    expect(fixture.target.querySelector('.key-list')).toBeNull();
    expect(fixture.text()).not.toContain('Repair shop');
  });
});

it('says that a key which was rotated already, or has ended, was not rotated', async () => {
  const { ready, confirm, row } = page([key({ label: 'sync' })], {
    'api.keys.rotate': () => {
      throw Object.assign(new Error('Conflict'), { data: { weftCode: 'Conflict' } });
    },
  });
  await ready();
  await confirm('Rotate', 'sync');
  await waitUntil(() => row('sync')?.textContent?.includes('This key wasn’t rotated.') ?? false);
  expect(row('sync')?.textContent).not.toContain('may or may not');
});

describe('a lost answer', () => {
  const lost = () => {
    throw new Error('Connection interrupted');
  };

  it.each(['issue', 'rotate', 'revoke'] as const)(
    'to %s stays uncertain, and sends nothing more, until the list is read',
    async (operation) => {
      const method = `api.keys.${operation}`;
      const fixture = page([key({ label: 'sync' })], { [method]: lost });
      const { ready, text, sent, answers, name, permit, submit, confirm } = fixture;
      const again = async () => {
        if (operation !== 'issue') {
          await confirm(operation === 'rotate' ? 'Rotate' : 'Revoke', 'sync');
          return;
        }
        name('sync');
        permit('read');
        submit();
      };
      const uncertain = `“sync” may or may not have been ${operation}d.`;
      await ready();
      answers['api.keys.list'] = lost;
      await again();
      await waitUntil(() => text().includes(uncertain));
      await waitUntil(() => text().includes('may be out of date'));
      await again();
      await waitUntil(() => text().includes(`${uncertain} The list has to load`));
      expect(text()).not.toContain('Nothing was changed');

      // The first press after the list is back shows it, and sends nothing by itself.
      delete answers['api.keys.list'];
      delete answers[method];
      await again();
      await waitUntil(() => text().includes(`${uncertain} The list is up to date now`));
      expect(sent(method)).toHaveLength(1);
      await again();
      await waitUntil(() => sent(method).length === 2);
      await waitUntil(() => !text().includes(uncertain));
    },
  );

  it('to a refused call is not called uncertain', async () => {
    const fixture = page([key({ label: 'sync' })], {
      'api.keys.rotate': () => {
        throw refusal();
      },
    });
    const { ready, text, sent, answers, confirm, panel } = fixture;
    await ready();
    answers['api.keys.list'] = lost;
    await confirm('Rotate', 'sync');
    await waitUntil(() => text().includes('not allowed to rotate this key'));
    await waitUntil(() => text().includes('may be out of date'));
    await confirm('Rotate', 'sync');
    await waitUntil(() => text().includes('The list has to load'));
    expect(text()).not.toContain('may or may not');
    delete answers['api.keys.list'];
    delete answers['api.keys.rotate'];
    await confirm('Rotate', 'sync');
    await waitUntil(() => panel() !== null);
    expect(sent('api.keys.rotate')).toHaveLength(2);
  });
});

it('drops one-time values and reconciles an uncertain write exactly once', async () => {
  const { target, text, click, ready, name, permit, submit, panel } = stage(driver.mountFixture);
  const value = (output: string) => target.querySelector(`[data-testid="${output}"]`)?.textContent;
  const issue = () => {
    name('sync');
    permit('read');
    submit();
  };
  await ready();
  issue();
  await waitUntil(() => text().includes('secret-value'));
  const writesWhileSecretVisible = Number(value('writes'));
  issue();
  expect(Number(value('writes'))).toBe(writesWhileSecretVisible);
  click('Inspect caches');
  expect(value('cache')).toContain('service');
  expect(value('cache')).not.toContain('secret-value');
  click('Close and discard the secret');
  expect(text()).not.toContain('secret-value');
  await waitUntil(() => text().includes('archive'));
  const readsBeforeRemount = Number(value('reads'));
  click('Toggle page');
  click('Toggle page');
  await ready();
  expect(Number(value('reads'))).toBe(readsBeforeRemount);
  expect(text()).toContain('archive');
  click('Delay response');
  const writesBeforePending = Number(value('writes'));
  issue();
  await waitUntil(() => Number(value('writes')) === writesBeforePending + 1);
  issue();
  click('Rotate sync');
  expect(Number(value('writes'))).toBe(writesBeforePending + 1);
  click('Resolve response');
  await waitUntil(() => text().includes('late-secret'));
  click('Close and discard the secret');
  click('Revoke sync');
  await waitUntil(() => text().includes('Whatever uses this key'));
  click('Cancel');
  expect(Number(value('writes'))).toBe(writesBeforePending + 1);
  click('Revoke sync');
  await waitUntil(() => text().includes('Whatever uses this key'));
  click('Revoke key');
  await waitUntil(() => Number(value('writes')) === writesBeforePending + 2);
  issue();
  await waitUntil(() => panel() !== null);
  click('Change authority');
  expect(text()).not.toContain('secret-value');
  await ready();
  click('Inspect caches');
  expect(value('cache')).not.toContain('["backchannel","A"');
  click('Delay response');
  const writesBeforeDelay = Number(value('writes'));
  issue();
  await waitUntil(() => Number(value('writes')) === writesBeforeDelay + 1);
  click('Change authority');
  click('Resolve response');
  await waitUntil(() => value('delivered') === 'true');
  await Promise.resolve();
  driver.flushSync();
  expect(text()).not.toContain('late-secret');
  await ready();
  click('Lose response');
  const beforeReads = Number(value('reads'));
  const beforeWrites = Number(value('writes'));
  issue();
  await waitUntil(() => text().includes('may or may not have been issued'));
  await waitUntil(() => Number(value('reads')) === beforeReads + 1);
  expect(Number(value('writes'))).toBe(beforeWrites + 1);
  expect(text()).not.toContain('secret-value');
});
