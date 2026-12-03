/** The only place the development command reads the process environment. */

/** Where executables are looked for. */
export function searchPath(): string {
  return process.env["PATH"] ?? "";
}

/**
 * The environment Wrangler starts with. Unless the developer says otherwise, Wrangler does not
 * fetch Cloudflare request metadata, so local development needs neither credentials nor a network.
 */
export function wranglerEnvironment(): Record<string, string | undefined> {
  return {
    ...process.env,
    CLOUDFLARE_CF_FETCH_ENABLED:
      process.env["CLOUDFLARE_CF_FETCH_ENABLED"] ?? "false",
  };
}
