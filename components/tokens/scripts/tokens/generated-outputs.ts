/**
 * The files the token generator writes that stay out of version control, relative to the tokens
 * package. `ensureCinderGenerated` (Cinder's `scripts/ensure-cinder-generated.ts`) watches them, so a
 * path that bypasses Turborepo regenerates a missing or stale one before it reads one.
 * `generator-outputs.integration.test.ts` fails when the generator writes an output this list omits.
 */
export const TOKENS_GENERATED_OUTPUTS = [
  'src/styles/tokens-base.css',
  'src/styles/token-utilities.css',
  'src/tokens/index.json',
  'src/tokens/registry.generated.json',
  'src/tokens/registry.generated.ts',
  'src/tokens/resolved/light.json',
  'src/tokens/resolved/dark.json',
  'src/tokens/resolved/light-reduced-motion.json',
  'src/tokens/resolved/dark-reduced-motion.json',
  'src/tokens/runtime/authoring-catalogue.generated.ts',
  'src/tokens/runtime/base-corpus.generated.ts',
  'src/tokens/runtime/package-version.generated.ts',
  'src/tokens/runtime/format-validator.generated.js',
  'src/tokens/runtime/format-validator.generated.d.ts',
  'src/tokens/runtime/resolver-validator.generated.js',
  'src/tokens/runtime/resolver-validator.generated.d.ts',
];
