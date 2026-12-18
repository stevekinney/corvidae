import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: StatusDot } =
  await import('@lostgradient/status-dot/components/status-dot/status-dot.svelte');

/**
 * No comma between metadata pieces (COR-2445 AC12). Pieces are told apart by a space and a step in
 * weight or colour, never by a drawn "," or a middle dot. StackedListItem's own test (COR-2449)
 * holds its rule; this one holds it for ApprovalCard, ToolCallRail and StatusDot's word with a
 * qualifier.
 */
describe('metadata pieces are not separated by a comma (COR-2445)', () => {
  test('ApprovalCard tells its pieces apart by a gap and a step, not a comma', () => {
    const css = readFileSync(
      new URL(
        '../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    expect(css).toMatch(
      /\.cinder-approval-card__line-tool:has\(\*\) \+ \.cinder-approval-card__line-source[^{]*\{\s*margin-inline-start: var\(--cinder-space-1-5\);/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__tool-label \{[^}]*font-weight: var\(--cinder-font-medium\)/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__risk-word \{[^}]*color: var\(--cinder-text-subtle\)/,
    );
    expect(css).toMatch(/time,[^{]*\{\s*font-variant-numeric: tabular-nums/s);
  });

  test('ApprovalCard sets who asked one step stronger than the time, in the line, the eyebrow and the detail ask (COR-2445)', () => {
    const css = readFileSync(
      new URL(
        '../../../approval-card/src/components/approval-card/approval-card.css',
        import.meta.url,
      ),
      'utf8',
    );
    expect(css).toMatch(
      /\.cinder-approval-card__line-source > span,\s*\.cinder-approval-card__eyebrow > span,\s*\.cinder-approval-card__detail-ask > span \{\s*color: var\(--cinder-text-muted\);/,
    );
  });

  test('StatusDot draws its word and qualifier as two pieces with no comma between them', () => {
    const { container } = render(StatusDot, { props: { word: 'Missed runs', qualifier: 4 } });
    const text = container.textContent?.replace(/\s+/g, ' ').trim();
    expect(text).toBe('Missed runs 4');
    expect(text).not.toContain(',');
    expect(container.querySelector('.cinder-status-dot__qualifier')?.textContent).toBe('4');
  });

  test('ToolCallRail tells its counts and duration apart by the summary gap and a colour step', () => {
    const css = readFileSync(
      new URL(
        '../../../tool-call-rail/src/components/tool-call-rail/tool-call-rail.css',
        import.meta.url,
      ),
      'utf8',
    );
    expect(css).toMatch(/\.cinder-tool-call-rail__summary \{[^}]*gap: var\(--cinder-space-1-5\)/);
    expect(css).toMatch(
      /\.cinder-tool-call-rail__summary-duration \{[^}]*color: var\(--cinder-text-subtle\)/,
    );
  });
});
