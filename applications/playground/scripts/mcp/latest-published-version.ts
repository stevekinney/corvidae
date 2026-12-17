/**
 * The build's lookup of a package's latest version on npm, for the MCP server's `publishedVersion`
 * (`write-knowledge-assets.ts`). It runs at build time and never in the Worker. A package that is
 * not on npm (Terminal), a registry that answers an error, and one that cannot be reached all
 * answer `null`, quietly: the answers describe `main`, and a missing version only means no release
 * of the package is known to be behind it.
 */

import { z } from 'zod';

const REGISTRY = 'https://registry.npmjs.org';
/** The most a lookup waits for the registry, so an unreachable one never stalls the build. */
const LOOKUP_TIMEOUT_MILLISECONDS = 5000;

const latestSchema = z.object({ version: z.string().min(1) });

/** The version of `packageName` that is published on npm, or `null`. */
export type PublishedVersionLookup = (packageName: string) => Promise<string | null>;

/** Look `packageName` up with `fetcher`, which defaults to the platform's `fetch`. */
export async function latestPublishedVersion(
  packageName: string,
  fetcher: typeof fetch = fetch,
): Promise<string | null> {
  try {
    // A scoped name's slash is encoded, as the registry's own clients send it.
    const response = await fetcher(`${REGISTRY}/${packageName.replace('/', '%2F')}/latest`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MILLISECONDS),
    });
    if (!response.ok) return null;
    const parsed = latestSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.version : null;
  } catch {
    return null;
  }
}
