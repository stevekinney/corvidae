import { expect, test, type CDPSession, type Page } from '@playwright/test';

/** A page whose browser has an authenticator that answers by itself, and a person who joined. */
async function joined(page: Page, baseURL: string) {
  const origin = `http://localhost:${new URL(baseURL).port}`;
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto(`${origin}/invite`);
  const invite = await page.locator('body').textContent();
  await page.goto(`${origin}/passkeys`);
  await page.getByLabel('Invite code').fill(invite!);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.locator('#button-result')).toHaveText(
    /^\{"status":"ok","recoveryCode":"\w{4}(-\w{4}){3}"\}$/,
  );
  const who = async () => {
    const response = await page.request.get(`${origin}/who`);
    return response.text();
  };
  const personId = await who();
  expect(personId).not.toBe('nobody');
  return { devtools, authenticatorId, who, personId };
}

/** Whether a press on the authenticator is made by itself. Without one, a prompt stays open. */
const answers = (devtools: CDPSession, authenticatorId: string, enabled: boolean) =>
  devtools.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled });

test('AC14: signs in from a button', async ({ page, baseURL }) => {
  const { who, personId } = await joined(page, baseURL!);
  await page.context().clearCookies();
  expect(await who()).toBe('nobody');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#button-result')).toHaveText('{"status":"ok"}');
  expect(await who()).toBe(personId);
});

test('AC14: signs in from autofill', async ({ page, baseURL }) => {
  const { who, personId } = await joined(page, baseURL!);
  await page.context().clearCookies();
  await page.getByRole('button', { name: 'Offer passkeys' }).click();
  await expect(page.locator('#autofill-result')).toHaveText('{"status":"ok"}');
  expect(await who()).toBe(personId);
});

test('AC14: a cancelled attempt stays signed out', async ({ page, baseURL }) => {
  const { devtools, authenticatorId, who, personId } = await joined(page, baseURL!);
  await page.context().clearCookies();
  await answers(devtools, authenticatorId, false);
  const asked = page.waitForResponse(/\/members\/access\/passkey\/options$/);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await asked;
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#button-result')).toHaveText('{"status":"cancelled"}');
  expect(await who()).toBe('nobody');
  // What the browser says when a person closes its prompt: the passkey can't be used.
  await answers(devtools, authenticatorId, true);
  await devtools.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#button-result')).toHaveText('{"status":"cancelled"}');
  expect(await who()).toBe('nobody');
  await devtools.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#button-result')).toHaveText('{"status":"ok"}');
  expect(await who()).toBe(personId);
});

test('AC14: the button takes over from autofill that waits', async ({ page, baseURL }) => {
  const { devtools, authenticatorId, who, personId } = await joined(page, baseURL!);
  await page.context().clearCookies();
  await answers(devtools, authenticatorId, false);
  const asked = page.waitForResponse(/\/members\/access\/passkey\/options$/);
  await page.getByRole('button', { name: 'Offer passkeys' }).click();
  await asked;
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#autofill-result')).toHaveText('{"status":"cancelled"}');
  // Only now can the authenticator answer, or it might have answered the autofill. A prompt that is
  // open already stays unanswered, so the button is pressed again.
  await answers(devtools, authenticatorId, true);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#button-result')).toHaveText('{"status":"ok"}');
  expect(await who()).toBe(personId);
});

test('AC14: a device that holds a passkey adds no second one, and forgets a removed one', async ({
  page,
  baseURL,
}) => {
  const { devtools, authenticatorId } = await joined(page, baseURL!);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.locator('#button-result')).toHaveText('{"error":"passkey-failed"}');
  await page.getByRole('button', { name: 'Forget the passkey' }).click();
  await expect(page.locator('#button-result')).toHaveText('"done"');
  await expect
    .poll(async () => {
      const held = await devtools.send('WebAuthn.getCredentials', { authenticatorId });
      return held.credentials.length;
    })
    .toBe(0);
});
