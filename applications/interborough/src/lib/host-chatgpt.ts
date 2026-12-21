import { z } from 'zod';

const PATH = '/host/chatgpt';
const statusSchema = z.object({
  available: z.boolean(),
  pending: z.boolean(),
  signedIn: z.boolean(),
  email: z.string().optional(),
  planUse: z.enum(['granted', 'not_granted']).optional(),
  expired: z.boolean().optional(),
  issue: z.enum(['usage-limit', 'not-eligible', 'sign-in-again']).optional(),
  attempt: z
    .object({
      id: z.string(),
      outcome: z.enum(['pending', 'completed', 'failed']),
    })
    .optional(),
});

/** Validated status of the host's ChatGPT connection. */
export type ChatgptConnection = z.infer<typeof statusSchema>;

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('The host could not update the ChatGPT connection.');
  return response.json();
}

/** Read the host's current ChatGPT connection status. */
export async function getChatgptConnection(signal?: AbortSignal): Promise<ChatgptConnection> {
  return statusSchema.parse(await request(PATH, signal === undefined ? {} : { signal }));
}

async function signInAddress(attemptId?: string) {
  const start = z
    .object({ authorizationUrl: z.url(), attemptId: z.string() })
    .parse(
      await (attemptId === undefined
        ? request(`${PATH}/sign-in`, { method: 'POST' })
        : request(`${PATH}/sign-in?${new URLSearchParams({ attempt: attemptId })}`)),
    );
  const url = new URL(start.authorizationUrl);
  if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize') {
    throw new Error('The host returned an unexpected ChatGPT sign-in address.');
  }
  return start;
}

/** Cancel the named sign-in attempt. */
export async function cancelChatgptSignIn(attemptId: string): Promise<void> {
  const query = new URLSearchParams({ attempt: attemptId });
  await request(`${PATH}/sign-in?${query}`, { method: 'DELETE' });
}

/** Clear local ChatGPT credentials and report their revocation status. */
export async function signOutOfChatgpt() {
  return z
    .object({
      clearedLocally: z.boolean(),
      revocation: z.enum(['confirmed', 'already_invalid', 'not_confirmed']),
    })
    .parse(await request(PATH, { method: 'DELETE' }));
}

/** Opens a browser tab before awaiting the host, preserving the click's popup permission. */
export async function openChatgptSignIn(attemptId?: string) {
  const browser = window.open('about:blank', '_blank');
  if (browser === null)
    throw new Error('Allow Interborough to open a browser tab, then try again.');
  browser.opener = null;
  try {
    const started = await signInAddress(attemptId);
    browser.location.replace(started.authorizationUrl);
    return started;
  } catch (error) {
    browser.close();
    throw error;
  }
}
