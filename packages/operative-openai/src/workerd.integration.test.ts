import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';
import { expect } from 'bun:test';

const outboundService = (request: Request) => {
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
