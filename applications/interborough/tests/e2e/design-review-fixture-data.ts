/**
 * The two design witnesses below begin with a real host mutation, then read its record through the
 * browser. The host's clock and the demo ledger's generated refund identifier are deliberately
 * outside Playwright's clock, so the response used for the witness is made repeatable here. This is
 * deliberately a response fixture, not a production clock or a paint mask: the page still renders
 * the real interaction and every unrelated response keeps its own data.
 */

import { CREATED_AT_METADATA_KEY } from 'conversationalist';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';

export const DESIGN_FIXTURE_REFUND_ID = '00000000-0000-4000-8000-000000000001';

export const DESIGN_FIXTURE_CREATED_AT = new Date(
  SAMPLE_NOW_MILLISECONDS - 2 * 60_000,
).toISOString();
const FIXTURE_UPDATED_AT = new Date(SAMPLE_NOW_MILLISECONDS - 60_000).toISOString();

const fixedNumber = (key: string): number | undefined => {
  if (key === 'requestedAt' || key === 'decidedAt') return SAMPLE_NOW_MILLISECONDS - 60_000;
  if (key === 'ageMilliseconds') return 60_000;
  return undefined;
};

/**
 * Rewrites only volatile fields that the fixture itself just created. Object identity is not
 * significant in JSON-RPC payloads, but the copy is important: Playwright may reuse `response`
 * after the route handler returns.
 */
export function stabilizeDesignFixtureData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stabilizeDesignFixtureData);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (key === 'refundId' && typeof entry === 'string') return [key, DESIGN_FIXTURE_REFUND_ID];
      if ((key === 'createdAt' || key === CREATED_AT_METADATA_KEY) && typeof entry === 'string') {
        return [key, DESIGN_FIXTURE_CREATED_AT];
      }
      if (key === 'savedAt' && typeof entry === 'string') return [key, FIXTURE_UPDATED_AT];
      if (key === 'updatedAt' && typeof entry === 'string') return [key, FIXTURE_UPDATED_AT];
      const number = fixedNumber(key);
      return [key, number ?? stabilizeDesignFixtureData(entry)];
    }),
  );
}
