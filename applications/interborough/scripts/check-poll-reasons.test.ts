import { describe, expect, test } from 'bun:test';

import { findUnexplainedPolls, POLL_REASONS } from './check-poll-reasons.ts';

describe('the poll-reason guard', () => {
  test('accepts a site whose line above names one of the six reasons', () => {
    for (const reason of POLL_REASONS) {
      expect(
        findUnexplainedPolls(`  // poll-reason: ${reason}\n  refetchInterval: 30_000,`),
      ).toEqual([]);
    }
  });

  test('finds each kind of site that has no reason', () => {
    const sources = [
      'createQuery(() => ({ refetchInterval: 30_000 }));',
      'const source = new PollingSource(read);',
      'const timer = setInterval(tick, 1000);',
      'const timer = setTimeout(flush, 100);',
      'globalThis.setTimeout(flush, 100);',
    ];
    for (const source of sources) {
      expect(findUnexplainedPolls(`const before = 1;\n${source}`)).toHaveLength(1);
    }
  });

  test('finds a reason that is not one of the six, or that sits two lines above', () => {
    expect(findUnexplainedPolls('// poll-reason: because\nsetTimeout(a, 1);')).toHaveLength(1);
    expect(
      findUnexplainedPolls('// poll-reason: timer\nconst a = 1;\nsetTimeout(a, 1);'),
    ).toHaveLength(1);
    expect(findUnexplainedPolls('// poll-reason: timer later\nsetTimeout(a, 1);')).toHaveLength(1);
  });

  test('ignores a comment that only mentions a poll, and a call that is not one', () => {
    expect(
      findUnexplainedPolls(
        [
          '// the refetchInterval is 30s',
          ' * a setTimeout( here is prose',
          'clearTimeout(timer);',
          'clearInterval(timer);',
        ].join('\n'),
      ),
    ).toEqual([]);
  });
});
