import { z } from 'zod';

export const specificationPath = z
  .string()
  .regex(/^applications\/interborough\/tests\/(?:e2e|panels)\/(?:[\w-]+\/)*[\w.-]+\.spec\.ts$/);
const render = z.object({
  sha: z.string(),
  sourceMode: z.literal('archive'),
  specification: specificationPath,
  scheme: z.enum(['light', 'dark']),
  data: z.enum(['both', 'showcase', 'stress']),
  chromiumRasterizationFlag: z.literal('--disable-gpu-rasterization'),
});
const captureScope = z.object({
  beforeSha: z.string(),
  afterSha: z.string(),
  reportDigest: z.string().regex(/^[0-9a-f]{64}$/),
  changedInterfacePaths: z.array(z.string()),
  selectedSpecifications: z.array(specificationPath).min(1),
  fixtureComponentSlugs: z.tuple([]),
  sourceMode: z.literal('archive'),
  scheme: z.enum(['both', 'light', 'dark']),
  data: render.shape.data,
  renders: z.object({ before: z.array(render), after: z.array(render) }),
});
export function sameList(actual: readonly string[], expected: readonly string[]): boolean {
  return (
    actual.length === expected.length && actual.every((value, index) => value === expected[index])
  );
}

export const additionalCapturesFile = 'additional-captures.json';

export const additionalCaptureBundle = z
  .array(
    z.object({
      report: z.string().min(1),
      screens: z.string(),
      scope: z.string().min(1),
    }),
  )
  .min(1);

/** Validate the scope and both render receipts against their report identity. */
export function decodeCaptureScope(
  bytes: Uint8Array,
  beforeSha: string,
  head: string,
  reportDigest: string,
) {
  const decoded = captureScope.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
  if (!decoded.success)
    throw new Error(
      `invalid capture scope: ${decoded.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  const scope = decoded.data;
  if (scope.beforeSha !== beforeSha || scope.afterSha !== head)
    throw new Error('capture scope does not name the recorded baseline and candidate');
  if (scope.reportDigest !== reportDigest)
    throw new Error('capture scope reportDigest does not match the diff report');
  const selected = new Set(scope.selectedSpecifications);
  if (!sameList(scope.selectedSpecifications, [...selected].toSorted()))
    throw new Error('capture scope specifications must be sorted and distinct');
  const schemes = scope.scheme === 'both' ? ['light', 'dark'] : [scope.scheme];
  const expected = scope.selectedSpecifications
    .flatMap((specification) => schemes.map((scheme) => `${specification} ${scheme}`))
    .toSorted();
  for (const [side, sha] of [
    ['before', beforeSha],
    ['after', head],
  ] as const) {
    const receipts = scope.renders[side];
    if (
      receipts.some((receipt) => receipt.sha !== sha || receipt.data !== scope.data) ||
      !sameList(
        receipts.map(({ specification, scheme }) => `${specification} ${scheme}`).toSorted(),
        expected,
      )
    )
      throw new Error(`capture scope ${side} renders do not match the selection`);
  }

  return scope;
}
