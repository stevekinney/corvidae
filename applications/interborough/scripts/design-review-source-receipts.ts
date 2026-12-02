/**
 * Joins the archived render receipts of one merged capture, after `design-review-merge.ts`: one
 * `capture-source.json` naming the exact revision, scheme, data and case each screen was rendered
 * from. Both `design-review-capture.yml` (a standalone archived capture) and
 * `design-review-compare.yml` (each arm of a paired one) run it from the revision that dispatched
 * them, because the candidate may predate it, so it imports no local module.
 *
 *   bun design-review-source-receipts.ts --out <merged directory> --shards <directory of shard directories>
 *       --sha <revision> --schemes light,dark --data <data> [--case <title>]
 */

/** What a merged `summary.json` says about its shards. */
interface MergedSummary {
  readonly shards: readonly { readonly name: string; readonly captures: number }[];
  readonly clean: boolean;
}

export async function mergeSourceReceipts(options: {
  readonly out: string;
  readonly shardsDirectory: string;
  readonly sha: string;
  readonly schemes: readonly string[];
  readonly data: string;
  readonly caseTitle?: string | null;
}): Promise<void> {
  const { out, shardsDirectory, sha, data, caseTitle = null } = options;
  const { shards, clean } = (await Bun.file(`${out}/summary.json`).json()) as MergedSummary;
  if (!clean) throw new Error('Archived capture has an unclean shard');
  const renders: unknown[] = [];
  for (const scheme of options.schemes) {
    const populated = shards.filter(
      ({ name, captures }) => captures > 0 && name.includes(`-${scheme}-`),
    );
    const [only] = populated;
    if (populated.length !== 1 || only === undefined)
      throw new Error(`Expected one ${scheme} render shard`);
    const file = Bun.file(`${shardsDirectory}/${only.name}/capture-source.json`);
    if (!(await file.exists()))
      throw new Error(`Missing archived render receipt from ${only.name}`);
    const receipt = (await file.json()) as Record<string, unknown> | null;
    if (
      receipt?.['sha'] !== sha ||
      receipt['sourceMode'] !== 'archive' ||
      receipt['scheme'] !== scheme ||
      receipt['data'] !== data ||
      (receipt['case'] ?? null) !== caseTitle ||
      typeof receipt['specification'] !== 'string'
    )
      throw new Error(`Invalid archived render receipt from ${only.name}`);
    renders.push(receipt);
  }
  await Bun.write(`${out}/capture-source.json`, JSON.stringify(renders) + '\n');
}

if (import.meta.main) {
  const values = new Map<string, string>();
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2)
    values.set(argv[index] ?? '', argv[index + 1] ?? '');
  const required = (name: string): string => {
    const value = values.get(name);
    if (value === undefined || value === '') throw new Error(`${name} is required`);
    return value;
  };
  await mergeSourceReceipts({
    out: required('--out'),
    shardsDirectory: required('--shards'),
    sha: required('--sha'),
    schemes: required('--schemes').split(','),
    data: required('--data'),
    caseTitle: values.get('--case') || null,
  });
}
