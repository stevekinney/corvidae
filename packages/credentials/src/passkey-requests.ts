/** Reading what a browser sends to the passkey routes, and the shapes of the answers. */
import {
  answeredChallenge,
  type AuthenticationCredential,
  type RegistrationCredential,
} from './passkey-ceremonies.ts';

const maximumBodyBytes = 64 * 1024;
const base64UrlText = /^[\w-]+$/;
/** 1 byte and 1,023 bytes, the bounds WebAuthn gives a credential id, in base64url. */
const credentialIdLength = { shortest: 2, longest: 1364 };

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isBase64Url = (value: unknown): value is string =>
  typeof value === 'string' && base64UrlText.test(value);

/** The body, or `null` when it is over 64 KB or can't be read. */
async function readBody(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return new Uint8Array();
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximumBodyBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}

/** The fields of a JSON object, or `null` for any other body. */
export async function readJson(request: Request): Promise<Fields | null> {
  const body = await readBody(request);
  if (!body) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** One text field and `returnTo` of a form. The field is `null` when it is missing or empty. */
export async function readForm(
  request: Request,
  name: string,
): Promise<{ value: string | null; returnTo: string | null }> {
  const contentType = request.headers.get('content-type') ?? '';
  const body = await readBody(request);
  if (!body) return { value: null, returnTo: null };
  try {
    const form = await new Response(body, {
      headers: { 'content-type': contentType },
    }).formData();
    const text = (field: string) => {
      const value = form.get(field);
      return typeof value === 'string' && value !== '' ? value : null;
    };
    return { value: text(name), returnTo: text('returnTo') };
  } catch {
    return { value: null, returnTo: null };
  }
}

/** A credential of the right shape, with the challenge it answers. */
type Answered<Credential> = { credential: Credential; challenge: string };

function readCredential(value: unknown): (Answered<Fields> & { response: Fields }) | null {
  if (!isObject(value) || !isObject(value['response'])) return null;
  const { id, rawId, type, response } = value;
  if (!isBase64Url(id) || rawId !== id || type !== 'public-key') return null;
  if (id.length < credentialIdLength.shortest || id.length > credentialIdLength.longest)
    return null;
  const clientData = response['clientDataJSON'];
  const challenge = isBase64Url(clientData) ? answeredChallenge(clientData) : null;
  return challenge === null ? null : { credential: value, challenge, response };
}

/** A new passkey as the browser sends it, or `null` when a field is missing or of another type. */
export function readRegistration(value: unknown): Answered<RegistrationCredential> | null {
  const read = readCredential(value);
  if (!read || !isBase64Url(read.response['attestationObject'])) return null;
  const transports = read.response['transports'];
  if (transports !== undefined && !Array.isArray(transports)) return null;
  return { ...read, credential: read.credential as unknown as RegistrationCredential };
}

/** A sign-in as the browser sends it, or `null` when a field is missing or of another type. */
export function readAuthentication(value: unknown): Answered<AuthenticationCredential> | null {
  const read = readCredential(value);
  if (
    !read ||
    !isBase64Url(read.response['authenticatorData']) ||
    !isBase64Url(read.response['signature'])
  )
    return null;
  const userHandle = read.response['userHandle'];
  if (userHandle !== undefined && userHandle !== null && typeof userHandle !== 'string')
    return null;
  return { ...read, credential: read.credential as unknown as AuthenticationCredential };
}

/** Headers with one `Set-Cookie` for each cookie. No answer of these routes may be cached. */
function headersWith(cookies: readonly (string | null)[], more: Record<string, string> = {}) {
  const headers = new Headers({ 'cache-control': 'no-store', ...more });
  for (const cookie of cookies) if (cookie !== null) headers.append('set-cookie', cookie);
  return headers;
}

/** A JSON answer: 200, or 400 when it carries an error. */
export const answerJson = (body: object, cookies: readonly (string | null)[] = []) =>
  Response.json(body, { status: 'error' in body ? 400 : 200, headers: headersWith(cookies) });

/** The answer to a write from another site. */
export const forbidden = () =>
  Response.json({ error: 'refused' }, { status: 403, headers: headersWith([]) });

/**
 * A form's 303, with a refusal's name as `error` in the query. An address that isn't a path on this
 * site becomes `/`. The path is checked again after parsing, because `/.//host` parses to `//host`.
 */
export function answerForm(
  origin: string,
  returnTo: string | null,
  error: string | null,
  cookies: readonly (string | null)[] = [],
): Response {
  const home = new URL('/', origin);
  let target = home;
  if (returnTo?.startsWith('/') && !returnTo.includes('\\') && URL.canParse(returnTo, origin)) {
    const parsed = new URL(returnTo, origin);
    if (parsed.origin === origin && !parsed.pathname.startsWith('//')) target = parsed;
  }
  // `returnTo` may be the address of an earlier refusal.
  if (error !== null) target.searchParams.set('error', error);
  else if (target.searchParams.has('error')) target.searchParams.delete('error');
  return new Response(null, {
    status: 303,
    headers: headersWith(cookies, { location: `${target.pathname}${target.search}${target.hash}` }),
  });
}
