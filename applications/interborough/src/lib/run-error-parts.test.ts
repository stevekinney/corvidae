import { describe, expect, it } from 'bun:test';

import { errorParts } from './run-error-parts.ts';

describe('errorParts', () => {
  it('splits the message, the data it ends with and the frames', () => {
    expect(
      errorParts(
        'WorkflowAgentStepError: Agent "assistant" failed (finish reason "error"): {"name":"AgentRunError","cause":{"code":"UNKNOWN"}}\n' +
          '    at failed (/Users/alice/app/workflow-agent-step.ts:56:23)\n' +
          '    at async file:///Users/alice/app/run.ts:9:2',
      ),
    ).toEqual([
      {
        kind: 'message',
        text: 'WorkflowAgentStepError: Agent "assistant" failed (finish reason "error")',
      },
      {
        kind: 'data',
        json: '{\n  "name": "AgentRunError",\n  "cause": {\n    "code": "UNKNOWN"\n  }\n}',
      },
      {
        kind: 'frames',
        frames: [
          { name: 'failed', location: 'workflow-agent-step.ts:56:23' },
          { location: expect.stringContaining('run.ts:9:2') },
        ],
      },
    ]);
  });

  it('keeps braces that are not JSON in the message', () => {
    expect(errorParts('Error: expected {name} in {template}')).toEqual([
      { kind: 'message', text: 'Error: expected {name} in {template}' },
    ]);
  });

  it('keeps a later cause after the frames before it', () => {
    const parts = errorParts(
      'Error: outer\n    at outer (src/a.ts:1:2)\nCaused by: Error: inner\n    at inner (src/b.ts:3:4)',
    );
    expect(parts.map((part) => part.kind)).toEqual(['message', 'frames', 'message', 'frames']);
    expect(parts[2]).toEqual({ kind: 'message', text: 'Caused by: Error: inner' });
  });

  it('reads the frames other browsers write', () => {
    expect(errorParts('load@file:///Users/alice/app.ts:4:5')).toEqual([
      { kind: 'frames', frames: [{ name: 'load', location: 'app.ts:4:5' }] },
    ]);
  });
});
