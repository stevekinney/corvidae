import type { CookieOptions } from "./types.ts";

export type ServerCookie = {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: Date | undefined;
  maxAge?: number | undefined;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "strict" | "lax" | "none";
  partitioned?: boolean;
};

/** Percent-decodes a value, or gives it back as it is when it isn't valid percent-encoding. */
export function decodeCookieValue(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sameSite(value: string): ServerCookie["sameSite"] {
  switch (value.toLowerCase()) {
    case "strict":
    case "lax":
    case "none":
      return value.toLowerCase() as ServerCookie["sameSite"];
    default:
      return undefined;
  }
}

type RequestCookie = { name: string; value: string };
type ReceivedCookie = { name: string; pair: string };

/** Drops the spaces and tabs around text. Every other character belongs to the cookie. */
function trimCookie(text: string) {
  const isSpace = (index: number) =>
    text[index] === " " || text[index] === "\t";
  let start = 0;
  let end = text.length;
  while (start < end && isSpace(start)) start += 1;
  while (end > start && isSpace(end - 1)) end -= 1;
  return text.slice(start, end);
}

const invalidCookieNameCharacters = new Set([
  "(",
  ")",
  "<",
  ">",
  "@",
  ",",
  ";",
  ":",
  "\\",
  '"',
  "/",
  "[",
  "]",
  "?",
  "=",
  "{",
  "}",
  " ",
]);

function containsCookieControlCharacter(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x20 || codeUnit === 0x7f) return true;
  }
  return false;
}

function containsInvalidCookieNameCharacter(name: string) {
  for (const character of name) {
    if (invalidCookieNameCharacters.has(character)) return true;
  }
  return false;
}

function validateCookieOptions(name: string, options: CookieOptions) {
  if (
    !name ||
    containsCookieControlCharacter(name) ||
    containsInvalidCookieNameCharacter(name)
  )
    throw new TypeError("Cookie names cannot contain invalid characters");
  if (
    options.path &&
    (containsCookieControlCharacter(options.path) || options.path.includes(";"))
  )
    throw new TypeError("Cookie paths cannot contain invalid characters");
  if (
    options.domain &&
    (containsCookieControlCharacter(options.domain) ||
      options.domain.includes(" ") ||
      options.domain.includes(";") ||
      options.domain.includes("\\") ||
      options.domain.includes("/"))
  )
    throw new TypeError("Cookie domains cannot contain invalid characters");
}

/** Request cookies preserve duplicate names and their header order from the native runtime. */
class RequestCookies implements Iterable<[string, string]> {
  #cookies: RequestCookie[];
  /**
   * Every cookie of the header as the request holds it, in its order. A cookie without a name has
   * an empty one here, and application code does not see it. Mutations leave this list as it is.
   */
  readonly received: readonly ReceivedCookie[];

  constructor(received: ReceivedCookie[]) {
    this.received = received;
    this.#cookies = received
      .filter(({ name }) => name)
      .map(({ name, pair }) => ({
        name,
        value: decodeCookieValue(trimCookie(pair.slice(pair.indexOf("=") + 1))),
      }));
  }

  get(name: string) {
    return this.#cookies.find((cookie) => cookie.name === name)?.value;
  }

  /** Replaces every cookie of this name, or removes them when there is no value. */
  set(name: string, value: string | undefined) {
    const first = this.#cookies.findIndex((cookie) => cookie.name === name);
    this.#cookies = this.#cookies.filter((cookie) => cookie.name !== name);
    if (value === undefined) return;
    this.#cookies.splice(first < 0 ? 0 : first, 0, {
      name,
      value,
    });
  }

  *[Symbol.iterator](): Iterator<[string, string]> {
    for (const cookie of this.#cookies) yield [cookie.name, cookie.value];
  }
}

/** Parses the request Cookie header into the values visible to application code. */
export function parseRequestCookies(header: string) {
  return new RequestCookies(
    header
      .split(";")
      .map(trimCookie)
      .filter(Boolean)
      .map((pair) => ({
        name: trimCookie(pair.slice(0, Math.max(0, pair.indexOf("=")))),
        pair,
      })),
  );
}

/**
 * Parses one Set-Cookie header without requiring a runtime-specific cookie implementation. The
 * value is as the header holds it, still encoded.
 */
export function parseSetCookie(header: string): ServerCookie | undefined {
  const [pair, ...attributes] = header.split(";");
  if (!pair) return undefined;
  const separator = pair.indexOf("=");
  if (separator < 1) return undefined;
  const name = trimCookie(pair.slice(0, separator));
  if (!name) return undefined;
  const cookie: ServerCookie = {
    name,
    value: trimCookie(pair.slice(separator + 1)),
  };

  for (const attribute of attributes) {
    const [rawName, ...rawValue] = attribute.trim().split("=");
    const attributeName = rawName?.trim().toLowerCase();
    const value = rawValue.join("=").trim();
    switch (attributeName) {
      case "domain":
        if (value) cookie.domain = value;
        break;
      case "path":
        if (value) cookie.path = value;
        break;
      case "expires": {
        const expires = new Date(value);
        if (!Number.isNaN(expires.getTime())) cookie.expires = expires;
        break;
      }
      case "max-age":
        // The last one decides, and counts as absent unless it is a whole number of seconds.
        cookie.maxAge = /^-?\d+$/.test(value) ? Number(value) : undefined;
        break;
      case "secure":
        cookie.secure = true;
        break;
      case "httponly":
        cookie.httpOnly = true;
        break;
      case "partitioned":
        cookie.partitioned = true;
        break;
      case "samesite": {
        const parsed = sameSite(value);
        if (parsed) cookie.sameSite = parsed;
        break;
      }
    }
  }
  return cookie;
}

/** Creates a cookie from an application mutation with the server's required defaults. */
export function createCookie(
  name: string,
  value: string,
  options: CookieOptions,
  secureByDefault: boolean,
): ServerCookie {
  if (typeof options.path !== "string")
    throw new TypeError("Cookies require an explicit path");
  if (options.expires && Number.isNaN(options.expires.getTime()))
    throw new RangeError("expires must be a valid Date");
  validateCookieOptions(name, options);
  return {
    name,
    value,
    httpOnly: true,
    secure: secureByDefault,
    sameSite: "lax",
    ...options,
    expires: options.expires && new Date(options.expires),
  };
}

/** Serializes a cookie in the order Bun used for Velveteen's existing response contract. */
export function serializeCookie(cookie: ServerCookie) {
  const attributes = [`${cookie.name}=${encodeURIComponent(cookie.value)}`];
  if (cookie.domain) attributes.push(`Domain=${cookie.domain}`);
  if (cookie.path) attributes.push(`Path=${cookie.path}`);
  if (cookie.expires)
    attributes.push(`Expires=${cookie.expires.toUTCString()}`);
  if (cookie.maxAge !== undefined) attributes.push(`Max-Age=${cookie.maxAge}`);
  if (cookie.secure) attributes.push("Secure");
  if (cookie.httpOnly) attributes.push("HttpOnly");
  if (cookie.partitioned) attributes.push("Partitioned");
  if (cookie.sameSite)
    attributes.push(
      `SameSite=${cookie.sameSite.charAt(0).toUpperCase()}${cookie.sameSite.slice(1)}`,
    );
  return attributes.join("; ");
}
