import { describe, expect, test } from 'bun:test';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import {
  DESIGN_FIXTURE_REFUND_ID,
  stabilizeDesignFixtureData,
} from './design-review-fixture-data.ts';

describe('stabilizeDesignFixtureData', () => {
  test('pins host timestamps and demo refund ids without changing other response data', () => {
    const source = {
      createdAt: '2026-12-04T12:00:00.000Z',
      updatedAt: '2026-12-04T12:01:00.000Z',
      reviews: [
        {
          requestedAt: 1,
          ageMilliseconds: 2,
          resolution: { decidedAt: 3 },
          approval: { arguments: { refundId: 'a-random-refund' } },
        },
      ],
      id: 'the-real-record-id',
      message: 'The real interaction remains visible.',
    };

    expect(stabilizeDesignFixtureData(source)).toEqual({
      createdAt: new Date(SAMPLE_NOW_MILLISECONDS - 2 * 60_000).toISOString(),
      updatedAt: new Date(SAMPLE_NOW_MILLISECONDS - 60_000).toISOString(),
      reviews: [
        {
          requestedAt: SAMPLE_NOW_MILLISECONDS - 60_000,
          ageMilliseconds: 60_000,
          resolution: { decidedAt: SAMPLE_NOW_MILLISECONDS - 60_000 },
          approval: { arguments: { refundId: DESIGN_FIXTURE_REFUND_ID } },
        },
      ],
      id: 'the-real-record-id',
      message: 'The real interaction remains visible.',
    });
    expect(source.reviews[0]?.approval.arguments.refundId).toBe('a-random-refund');
  });
});
