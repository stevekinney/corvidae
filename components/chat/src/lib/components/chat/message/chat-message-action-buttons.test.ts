/**
 * Source-contract regression for the chat message action buttons (Slice 1 of
 * the P7 editors-and-complex residual audit).
 *
 * `ChatMessage` is too heavy to mount usefully in happy-dom for these CSS/touch
 * concerns, so we assert against the component source text. The Playwright
 * slice (`tests/editors-complex-residual.playwright.ts`) covers the rendered
 * computed-style behavior.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(import.meta.dir, 'chat-message.svelte'), 'utf8');

describe('chat message action buttons', () => {
  test('copy action uses CopyButton with both shared base class and copy-specific class', () => {
    // CopyButton receives the classes as a prop; source shows them in the `class` attribute value.
    expect(source).toContain('chat-message-action-button chat-message-copy');
    // The edit button still renders a raw button with the shared base class.
    expect(source).toContain('class="chat-message-action-button chat-message-edit-button"');
  });

  test('default and transcript action buttons each use the shared base selector', () => {
    const withoutTouchBlock = source.replace(extractTouchMediaBlock(source), '');
    // The selector is wrapped in :global() so Svelte scoping does not prevent it
    // from reaching the CopyButton child component's rendered <button>.
    // Default message actions and transcript line actions have separate layout contexts, so each
    // owns one base rule while their touch overrides remain inside media blocks.
    const baseRuleMatches = withoutTouchBlock
      .replaceAll('.chat-message-line :global(.chat-message-action-button)', '')
      .match(/(?::global\()?\.chat-message-action-button(?:\))?\s*\{/g);
    expect(baseRuleMatches).not.toBeNull();
    expect(baseRuleMatches).toHaveLength(1);
  });

  test('a message that ends on an answered question receipt is never content-skipped', () => {
    // `content-visibility: auto` contains paint at the message's edge and would cut the 44px
    // area of the receipt's Change action where the message ends.
    expect(source).toMatch(
      /\.chat-message:has\(:global\(\.chat-question-receipt\)\),\s*\.chat-message:has\(:global\(\.chat-question-choices\)\),[^{]*\.chat-message:has\(:global\(\.chat-tool-call-timeline\)\) \{\s*content-visibility: visible;/,
    );
  });

  test('a message that holds a step group is never content-skipped', () => {
    // A step row is painted at its text height and its 44px hit area overhangs it by about 12px;
    // paint containment at the message's padding edge would cut that overhang off.
    expect(source).toContain(':has(:global(.chat-tool-call-timeline))');
  });

  test('a message that holds an open question is never content-skipped either', () => {
    // The last choice row's 44px area overhangs its 38px card; paint containment at the message's
    // edge would hand a tap below the card to the message.
    expect(source).toContain(':has(:global(.chat-question-choices))');
  });

  test('the transcript line spaces its time and actions evenly and starts on the content edge', () => {
    const lineRule = extractRule(source, '.chat-message-line {\n    position: relative;');
    expect(lineRule).toContain('gap: var(--cinder-space-2)');
    // The actions' 44px hit areas overhang the line; a stacking position keeps the next bubble
    // (a `content-visibility: auto` stacking context) from painting over that overhang.
    expect(lineRule).toContain('z-index: 1;');
    const actionsRule = extractRule(source, '\n  .chat-message-line-actions {');
    expect(actionsRule).toContain('gap: var(--cinder-space-2)');
    const buttonRule = extractRule(
      source,
      '.chat-message-line :global(.chat-message-action-button) {',
    );
    expect(buttonRule).toContain('padding: 0;');
    expect(buttonRule).toContain('justify-content: center;');
    expect(buttonRule).toContain('min-inline-size: 1.5rem;');
  });

  test('on a touch screen each line action keeps its painted box and takes a layout-free hit region that is under 44px and clear of text (C#3, COR-2406)', () => {
    const coarse = extractMediaBlock(
      source,
      '@media (any-pointer: coarse) {',
      ':global(.chat-message-action-button:not(.cinder-button))::after',
    );
    // Owner decision of 2026-11-15 (COR-2406): the region is the line's box plus the gap below it,
    // smaller than 44px, with no reach above into the answer's text and half the action gap across.
    expect(coarse).toContain('inset-block-start: 0;');
    expect(coarse).toContain('inset-block-end: calc(var(--_cinder-chat-row-gap, 0px) * -1);');
    expect(coarse).toContain('inset-inline: calc(var(--cinder-space-2) / -2);');
    expect(coarse.replace(/\s+/g, ' ')).toContain(
      ".chat-message-line :global(.cinder-button.chat-message-action-button[data-cinder-hit-target='44'])::before",
    );
    // Copy draws its own region from a pseudo-element of its own, which takes the same split.
    expect(coarse.replace(/\s+/g, ' ')).toContain(
      '.chat-message-line :global(.cinder-copy-button.chat-message-action-button)::before',
    );
    expect(coarse).not.toContain('inset: calc');
    expect(source).not.toContain(
      'min-block-size: var(--cinder-touch-target-min);\n      margin-block',
    );
  });

  test('a compact stopped turn reserves a 44px lane for Cinder Button hit areas', () => {
    // The Buttons deliberately retain size="sm" (a 28px painted face). Their Cinder-owned
    // pseudo-elements expand to 44px on coarse pointers, so the wrapper must occupy that lane
    // rather than letting the lower overhang intercept Message details below.
    const coarse = extractMediaBlock(
      source,
      '@media (any-pointer: coarse) {',
      '.chat-turn-actions',
    );
    expect(coarse).toContain('padding-block: var(--cinder-space-2);');
    expect(source).toMatch(/class="chat-turn-action"\s+size="sm"\s+variant="secondary"/u);
    expect(source).toMatch(/class="chat-turn-action"\s+size="sm"\s+variant="primary"/u);
  });

  test('Regenerate is an optional action that follows Quote, in both presentations', () => {
    expect(source).toContain('onRegenerate?: ((messageId: string) => TurnCommandAnswer)');
    expect(source).toContain('chat-message-action-button chat-message-regenerate-button');
    expect(source.indexOf('chat-message-quote-button')).toBeLessThan(
      source.indexOf('chat-message-regenerate-button'),
    );
  });

  test('assistant bubbles use body rhythm and action cells without an inter-button gap', () => {
    const assistantRule = extractRule(
      source,
      ".chat-message-wrapper[data-role='assistant'] .chat-message {",
    );
    // A bubble keeps the user bubble's block padding, so its role label and last line stand clear
    // of the border; the borderless transcript presentation keeps none.
    expect(assistantRule).toContain('padding-block: var(--cinder-space-2);');
    expect(assistantRule).not.toContain('padding-block: 0;');
    const transcriptAssistantRule = extractRule(
      source,
      ".chat-message-wrapper[data-presentation='transcript'][data-role='assistant'] .chat-message {",
    );
    expect(transcriptAssistantRule).toContain('padding-block: 0;');
    const actionsRule = extractRule(source, '.chat-message-actions {');
    expect(actionsRule).toContain('gap: 0;');
    const buttonRule = extractRule(source, ':global(.chat-message-action-button) {');
    expect(buttonRule).toContain('min-width: var(--cinder-touch-target-min);');
    expect(buttonRule).toContain('min-height: var(--cinder-touch-target-min);');
  });

  test('keeps keyboard focus visible on the painted face of each action', () => {
    const focusRule = extractRule(
      source,
      '.chat-message-line :global(.chat-message-action-button:focus-visible) {',
    );
    expect(focusRule).toContain('box-shadow: var(--_cinder-focus-ring-shadow);');
    expect(source).not.toContain(
      '.chat-message-line :global(.chat-message-action-button:focus-visible)::before',
    );
    expect(source).toContain('.chat-message-not-sent-icon:focus-visible');
    expect(source).toContain('outline: var(--cinder-ring-width) solid var(--cinder-ring-color);');
  });

  test('a settled assistant turn draws an unavailable action disabled rather than omitting it', () => {
    expect(source).toContain('disabled={!regenerateAvailable}');
    expect(source).toContain('disabled={quoteDisabled || !quoteAvailable}');
  });

  test('an RTL reply line takes the message direction, time first', () => {
    const rule = extractRule(
      source,
      ".chat-message-wrapper[data-message-direction='rtl'][data-role='assistant'] .chat-message-line {",
    );
    expect(rule).toContain('direction: rtl;');
    expect(rule).toContain('justify-content: flex-start;');
  });

  test('base rule uses border-box sizing and a transparent reserving border', () => {
    const withoutTouchBlock = source.replace(extractTouchMediaBlock(source), '');
    const baseRule = extractRule(withoutTouchBlock, ':global(.chat-message-action-button) {');
    expect(baseRule).toContain('box-sizing: border-box');
    expect(baseRule).toContain('border: 1px solid transparent');
  });

  test('touch media block gives a resting background and border-color', () => {
    const touchBlock = extractTouchMediaBlock(source);
    expect(touchBlock).toContain('.chat-message-action-button');
    expect(touchBlock).toMatch(
      /(?::global\()?\.chat-message-action-button(?:\))?\s*\{[^}]*background:/,
    );
    expect(touchBlock).toMatch(
      /(?::global\()?\.chat-message-action-button(?:\))?\s*\{[^}]*border-color:/,
    );
  });

  test('narrow-viewport footer reset uses logical inset properties', () => {
    const resetBlock = extractRule(
      source,
      ".chat-message-wrapper[data-role='snapshot'] .chat-message-footer {",
    );
    expect(resetBlock).toContain('inset-inline-start: 0');
    expect(resetBlock).toContain('inset-inline-end: auto');
    expect(resetBlock).not.toMatch(/(^|\s)left:\s*0/);
    expect(resetBlock).not.toMatch(/(^|\s)right:\s*auto/);
  });

  test('below-bubble footer spacing is an in-box hover bridge', () => {
    // Use a line-start regex so the lookup is not sensitive to indentation.
    const footerRule = extractRule(source, /(?:^|\n)\s*\.chat-message-footer\s*\{/);
    expect(footerRule).toContain('padding-top: var(--cinder-space-1)');
    expect(footerRule).not.toContain('margin-top: var(--cinder-space-1)');

    const mediaIdx = source.indexOf('@media (max-width: 480px)');
    expect(mediaIdx).toBeGreaterThan(-1);
    const desktopRules = source.slice(0, mediaIdx);
    for (const role of ['developer', 'system', 'snapshot', 'tool-call', 'tool-result']) {
      expect(desktopRules).not.toContain(
        `.chat-message-wrapper[data-role='${role}'] .chat-message-footer {`,
      );
    }

    const toolPairRule = extractRule(
      source,
      '.chat-message-wrapper[data-tool-pair] .chat-message-footer {',
    );
    expect(toolPairRule).not.toMatch(/(?:margin|padding)-top:/);
  });

  test('desktop side footers clear the below-bubble bridge', () => {
    for (const role of ['user', 'assistant']) {
      const rule = extractRule(
        source,
        `.chat-message-wrapper[data-role='${role}'] .chat-message-footer {`,
      );
      expect(rule).toContain('padding-top: 0');
    }
  });

  test('RTL side footers stay on the center-facing edge while actions retain order', () => {
    expect(source).toContain(
      ".chat-message-wrapper:dir(rtl)[data-role='user'] .chat-message-footer",
    );
    expect(source).toContain(
      ".chat-message-wrapper:dir(rtl)[data-role='assistant'] .chat-message-footer",
    );
    const actionsRule = extractRule(source, '.chat-message-actions {');
    expect(actionsRule).toContain('direction: ltr;');
  });

  test('narrow side footers restore the below-bubble hover bridge', () => {
    const resetBlock = extractRule(
      source,
      ".chat-message-wrapper[data-role='snapshot'] .chat-message-footer {",
    );
    expect(resetBlock).toContain('padding-top: var(--cinder-space-1)');
    expect(resetBlock).not.toContain('margin-top: var(--cinder-space-1)');
    // Ensures `bottom: 0` from the user/assistant desktop side-footer rules is
    // cleared, preventing both `top` and `bottom` being set simultaneously and
    // collapsing/overconstraining the below-bubble footer box.
    expect(resetBlock).toContain('bottom: auto');
  });

  test('coarse citations reserve room before the separate message toolbar', () => {
    expect(source).toContain(
      '.chat-message-wrapper:has(:global(.cinder-citation)) .chat-message-body {',
    );
    expect(source).toContain('padding-block-end: var(--cinder-space-2);');
  });

  test('touch footer space follows below-bubble placement and rendered content', () => {
    const narrowBlock = extractMediaBlock(source, '@media (max-width: 480px) {');
    const narrowTouchBlock = extractMediaBlock(
      narrowBlock,
      '@media (hover: none) or (pointer: coarse) {',
    );
    const wideTouchBlock = extractTouchMediaBlock(source, "[data-role='system']:has(");

    for (const role of ['user', 'assistant']) {
      expect(narrowTouchBlock).toContain(`.chat-message-wrapper[data-role='${role}']:has(`);
    }
    expect(narrowTouchBlock).not.toMatch(/\.chat-message-wrapper\s*\{[^}]*margin-block-end:/s);

    for (const role of ['system', 'developer', 'tool-call', 'tool-result', 'snapshot']) {
      expect(wideTouchBlock).toContain(`.chat-message-wrapper[data-role='${role}']:has(`);
    }
    expect(wideTouchBlock).toContain(
      'margin-block-end: calc(var(--cinder-touch-target-min) + var(--cinder-space-1))',
    );
    expect(wideTouchBlock).not.toContain("[data-role='user']:has(");
    expect(wideTouchBlock).not.toContain("[data-role='assistant']:has(");

    expect(narrowBlock.replace(narrowTouchBlock, '')).not.toContain('margin-block-end:');
  });

  // Regression for #777: a `display: none` footer on tool-paired rows can
  // never be resurrected by the shared `:hover`/`:focus-within` rule (which
  // only toggles opacity/pointer-events), making retry/edit/copy and any
  // consumer `messageActions` snippet content permanently unreachable by
  // mouse or keyboard on those rows.
  test('tool-pair footer override hides via opacity, not display: none', () => {
    const rule = extractRule(
      source,
      '.chat-message-wrapper[data-tool-pair] .chat-message-footer {',
    );
    expect(rule).not.toContain('display: none');
    expect(rule).toContain('opacity: 0');
    expect(rule).toContain('pointer-events: none');
  });

  test('the shared hover/focus-within reveal rule applies to every wrapper, including tool-paired rows', () => {
    // No role- or attribute-scoped selector narrows this rule away from
    // `[data-tool-pair]` wrappers — it targets the generic `.chat-message-wrapper`.
    // Whitespace-tolerant (rather than an exact-string match) so a future
    // formatter pass on `chat-message.svelte` can't silently break this
    // assertion.
    expect(source).toMatch(
      /\.chat-message-wrapper:hover\s+\.chat-message-footer\s*,\s*\.chat-message-wrapper:focus-within\s+\.chat-message-footer\s*\{/,
    );
  });

  test('keyboard focus within any message wrapper still reveals its footer', () => {
    expect(source).toMatch(
      /\.chat-message-wrapper:focus-within\s+\.chat-message-footer\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/s,
    );
  });

  test('touch devices reveal the tool-pair footer too, matching its higher specificity', () => {
    // The tool-pair hidden-state override has higher specificity than the
    // bare `.chat-message-footer` touch rule, so it needs its own entry in
    // the touch media block or tool-paired rows stay unreachable on touch.
    const touchBlock = extractTouchMediaBlock(
      source,
      '.chat-message-wrapper[data-tool-pair] .chat-message-footer',
    );
    expect(touchBlock).toContain('.chat-message-wrapper[data-tool-pair] .chat-message-footer');
  });
});

function extractRule(text: string, opening: string | RegExp): string {
  let bodyStart: number;
  if (typeof opening === 'string') {
    const start = text.indexOf(opening);
    if (start === -1) throw new Error(`rule not found: ${opening}`);
    bodyStart = start + opening.length;
  } else {
    // Clone regex without global/sticky flags to avoid lastIndex flakiness
    const flags = opening.flags.replace(/[gy]/g, '');
    const match = new RegExp(opening.source, flags).exec(text);
    if (!match) throw new Error(`rule not found: ${opening}`);
    bodyStart = match.index + match[0].length;
  }
  const end = text.indexOf('}', bodyStart);
  return text.slice(bodyStart, end);
}

function extractTouchMediaBlock(
  text: string,
  contains: string = '.chat-message-action-button',
): string {
  const marker = '@media (hover: none) or (pointer: coarse) {';
  return extractMediaBlock(text, marker, contains);
}

function extractMediaBlock(text: string, marker: string, contains?: string): string {
  let searchFrom = 0;
  for (;;) {
    const start = text.indexOf(marker, searchFrom);
    if (start === -1) {
      const qualifier = contains ? ` containing "${contains}"` : '';
      throw new Error(`media block${qualifier} not found: ${marker}`);
    }
    let depth = 0;
    let i = text.indexOf('{', start);
    const bodyStart = i + 1;
    for (; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') {
        depth--;
        if (depth === 0) {
          const body = text.slice(bodyStart, i);
          if (!contains || body.includes(contains)) return body;
          searchFrom = i + 1;
          break;
        }
      }
    }
    if (depth !== 0) throw new Error(`media block not balanced: ${marker}`);
  }
}
