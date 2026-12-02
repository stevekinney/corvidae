import { isAbsolute } from 'node:path';

import { wranglerOptionsOf, type WranglerOptions } from './wrangler-options.ts';

/**
 * Read a `wrangler.jsonc` or `wrangler.json` and translate it into Miniflare options. The file's
 * `compatibility_date` must equal `compatibilityDate`.
 */
export async function readWranglerOptions(
  file: string,
  compatibilityDate: string,
): Promise<WranglerOptions> {
  if (!isAbsolute(file)) throw new Error(`The wrangler path must be absolute: ${file}`);
  if (!/\.jsonc?$/.test(file)) {
    throw new Error(
      `The wrangler file must be a wrangler.jsonc or wrangler.json file: ${file}. TOML is not supported.`,
    );
  }
  let config: unknown;
  try {
    config = Bun.JSONC.parse(await Bun.file(file).text());
  } catch (failure) {
    throw new Error(
      `Unable to read the wrangler file ${file}: ${failure instanceof Error ? failure.message : String(failure)}`,
      { cause: failure },
    );
  }
  return wranglerOptionsOf(config, file, compatibilityDate);
}
