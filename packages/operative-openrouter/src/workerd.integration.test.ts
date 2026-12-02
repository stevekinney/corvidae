import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

let calls = 0;
const outboundService = (request: Request) => {
  calls += 1;
  expect(request.method).toBe('POST');
  return Response.json({
    model: 'jev-smoke',
    answers: { decision: { type: 'noul', noul: 1 } },
    usage: { input_tokens: 1, output_tokens: 1 },
  });
};

await runSuiteInWorkerd({
  suite: new URL('./workerd.workerd-suite.ts', import.meta.url).pathname,
  outboundService,
});

test('operative-openrouter workerd smoke made one outbound request', () => {
  expect(calls).toBe(1);
});
