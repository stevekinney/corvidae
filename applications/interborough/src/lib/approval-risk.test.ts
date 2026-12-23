import { describe, expect, test } from 'bun:test';

import { approvalRisk, tierOfTool } from './approval-risk.ts';

describe('approvalRisk', () => {
  test('takes the catalog’s tier over the high risk every undeclared approval carries', () => {
    expect(approvalRisk('mutating', 'high')).toBe('medium');
    expect(approvalRisk('read-only', 'high')).toBe('low');
    expect(approvalRisk('dangerous', 'medium')).toBe('high');
  });

  test('keeps the approval’s own risk for a tool the catalog does not classify', () => {
    expect(approvalRisk(null, 'high')).toBe('high');
    expect(approvalRisk(undefined, 'medium')).toBe('medium');
    expect(approvalRisk(undefined, undefined)).toBeUndefined();
  });
});

describe('tierOfTool', () => {
  const tools = [{ name: 'bureau:workflows-create', tier: 'mutating' }];

  test('finds a namespaced tool by either form of its name', () => {
    expect(tierOfTool('bureau:workflows-create', tools)).toBe('mutating');
    expect(tierOfTool('bureau__workflows-create', tools)).toBe('mutating');
  });

  test('answers nothing for an unlisted tool or a catalog not read yet', () => {
    expect(tierOfTool('issue-refund', tools)).toBeUndefined();
    expect(tierOfTool('issue-refund', undefined)).toBeUndefined();
  });
});
