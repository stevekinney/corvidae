import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const sources = [
  './diff-review-comment-item.svelte',
  '../review-editor/comment-sidebar.svelte',
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));

describe('resolved and outdated comment badges', () => {
  test.each(sources.map((source, index) => [index, source] as const))(
    'source %i fills its status badges with the soft background token, not the solid-leaning subtle one',
    (_index, source) => {
      expect(source).toContain('var(--cinder-status-success-background)');
      expect(source).toContain('var(--cinder-status-warning-background)');
      expect(source).not.toContain('--cinder-status-success-subtle');
      expect(source).not.toContain('--cinder-status-warning-subtle');
    },
  );
});
