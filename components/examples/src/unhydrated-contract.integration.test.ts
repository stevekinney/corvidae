/// <reference lib="dom" />
/**
 * Every Cinder component's server HTML, from every one of its examples, against the unhydrated-page
 * rules (COR-3480, `PLATFORM-POLICY.md`): text passed as children is there, a field given a name has
 * a control that submits it, and a form a component draws itself posts or has an action. A
 * component that cannot meet a rule records it, with why, in its `<name>.meta.json`.
 *
 * What a browser hides is judged by `components/core/browser/tests/unhydrated-contract.playwright.ts`.
 */

import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';

import {
  compareExemptions,
  describeViolations,
  discoverContractComponents,
  judgeServerRender,
  renderContractExamples,
  SERVER_RULES,
  unrenderedComponents,
  untracedComponents,
} from '../browser/fixture-support/scripts/unhydrated-contract.ts';

setupHappyDom();

const { components, errors } = discoverContractComponents();
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const rendered = await renderContractExamples(components);

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
}

const violations = rendered.flatMap((example) => judgeServerRender(example, components, parseHtml));
const { unexpected, stale } = compareExemptions(violations, components, SERVER_RULES);

// Read from each run's renders, never from a list someone keeps.
const untraced = untracedComponents(components, rendered);
process.stdout.write(
  `No example passes these ${untraced.length} components text the server rules check: ${untraced.join(', ')}\n` +
    'The server rules never check text inside {#if} or {#await} blocks, or in named snippets.\n',
);

describe('the server HTML of every Cinder example', () => {
  test("reads every component's metadata, exemptions and their reasons included", () => {
    expect(errors).toEqual([]);
  });

  test('renders every component', () => {
    expect(components.size).toBeGreaterThan(0);
    expect(unrenderedComponents(components, rendered)).toEqual([]);
  });

  test('meets the rules, or records why a component cannot', () => {
    expect(describeViolations(unexpected)).toEqual([]);
  });

  test('keeps no exemption a component no longer needs', () => {
    expect(stale).toEqual([]);
  });
});
