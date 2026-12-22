import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'postcss';

import {
  checkComponentCssSource,
  COMPONENT_LAYER_NAME,
  formatViolation,
  isSingleComponentLayer,
  LAYER_ORDER_PRELUDE,
} from './check-component-css.ts';

const fakePath = '/virtual/test/component.css';
const tabs = join(import.meta.dir, '../../../components/tabs/src/components/tabs/tabs.css');

/** A valid sidecar needs both the layer order and the component wrapper. */
function layered(inner: string): string {
  return `${LAYER_ORDER_PRELUDE}\n@layer cinder.components {\n${inner}\n}`;
}

function layeredWithoutPrelude(inner: string): string {
  return `@layer cinder.components {\n${inner}\n}`;
}

describe('checkComponentCssSource', () => {
  it('passes a well-scoped component sidecar', () => {
    const source = layered(`
      .cinder-button {
        background: var(--cinder-button-background);
        color: var(--cinder-button-foreground);
      }
      .cinder-button:hover {
        background: var(--cinder-button-hover-background);
      }
      .cinder-button[data-variant='primary'] {
        --cinder-button-background: blue;
      }
    `);
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
  });

  it('allows leading comments before the order prelude', () => {
    const source = `/* license header */\n${layered(`.cinder-button { color: red; }`)}`;
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
  });

  it('allows scoped descendants of forbidden tags', () => {
    const source = layered(`
      .cinder-button > * { margin-inline-end: 0; }
      .cinder-banner :where(html) { color: inherit; }
    `);
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
  });

  it('allows class lists nested inside functional pseudos', () => {
    const source = layered(`
      :is(.cinder-button, .cinder-button-group) { color: red; }
      :where(.cinder-card) { padding: 1rem; }
      :not(.cinder-button-icon).cinder-button { font-weight: 600; }
    `);
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
  });

  it('rejects :root at the top level (inside the layer)', () => {
    const source = layered(`:root { --cinder-color-fg: black; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe(':root');
  });

  it('rejects :where(:root) — globals hidden inside a functional pseudo', () => {
    const source = layered(`:where(:root) { --cinder-color-fg: black; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe(':where(:root)');
  });

  it('rejects :is(html, body)', () => {
    const source = layered(`:is(html, body) { font-family: sans-serif; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe(':is(html, body)');
  });

  it('rejects html and body selectors', () => {
    const source = layered(`html { font-size: 16px; } body { margin: 0; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(2);
    expect(violations.map((v) => v.selector)).toEqual(['html', 'body']);
  });

  it('rejects raw tag selectors with no class anchor', () => {
    const source = layered(`button { all: unset; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe('button');
  });

  it('rejects bare universal selectors', () => {
    const source = layered(`* { box-sizing: border-box; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe('*');
  });

  it('rejects universal + pseudo at the top level', () => {
    const source = layered(`*:focus { outline: 2px solid blue; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe('*:focus');
  });

  it('rejects bare attribute selectors at the top level', () => {
    const source = layered(`[data-theme='dark'] { background: black; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toContain('data-theme');
  });

  it('requires the @layer cinder.components wrapper — bare rules fail', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n.cinder-button { color: red; }`;
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('@layer cinder.components');
  });

  it('rejects a wrapper with the wrong layer name', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@layer components { .cinder-button { color: red; } }`;
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations.some((v) => v.message.includes('@layer cinder.components'))).toBe(true);
  });

  it('rejects rules sitting outside the layer wrapper', () => {
    const source = `${layered(`.cinder-button { color: red; }`)}\n.cinder-leaked { color: blue; }`;
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations.some((v) => v.message.includes('@layer cinder.components'))).toBe(true);
  });

  it('requires the cascade-layer order prelude as line 1', () => {
    const source = layeredWithoutPrelude(`.cinder-button { color: red; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.some((v) => v.message.includes('order prelude'))).toBe(true);
  });

  it('rejects a sidecar where the prelude is not the first node', () => {
    const source = `@import '../tab/tab.css';\n${LAYER_ORDER_PRELUDE}\n@layer cinder.components { .cinder-tabs {} }`;
    const violations = checkComponentCssSource(source, tabs);
    expect(violations.some((v) => v.message.includes('must be the FIRST line'))).toBe(true);
  });

  it('accepts the prelude before sibling-leaf imports and the wrapper', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '../tab/tab.css';\n@layer cinder.components { .cinder-tabs { display: flex; } }`;
    expect(checkComponentCssSource(source, tabs)).toEqual([]);
  });

  it('rejects @import at-rules', () => {
    const source = layered(`@import './tokens.css'; .cinder-button { color: red; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.some((v) => v.message.includes('@import'))).toBe(true);
  });

  it('allows leading sibling-leaf @import for compound-parent family aggregation', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '../tab/tab.css';\n@import '../tab-list/tab-list.css';\n@layer cinder.components { .cinder-tabs { display: flex; } }`;
    expect(checkComponentCssSource(source, tabs)).toEqual([]);
  });

  it('rejects missing sibling and family leaves even when their names match', () => {
    for (const path of [
      '../missing/missing.css',
      '@lostgradient/wrong/components/select/select.css',
    ]) {
      const source = `${LAYER_ORDER_PRELUDE}\n@import '${path}';\n@layer cinder.components { .cinder-tabs {} }`;
      expect(
        checkComponentCssSource(source, tabs).some((v) => v.message.includes('does not resolve')),
      ).toBe(true);
      expect(isSingleComponentLayer(parse(source, { from: tabs }))).toBe(false);
    }
  });

  it('allows leading private component imports', () => {
    // Synthetic tree: no shipped component imports an `_internal/*.css`
    // partial today, but the allowance is still part of the contract.
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-ok-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      const internalDirectory = join(root, 'src/components/_internal');
      mkdirSync(componentDirectory, { recursive: true });
      mkdirSync(internalDirectory, { recursive: true });
      writeFileSync(
        join(internalDirectory, 'shared-partial.css'),
        `${LAYER_ORDER_PRELUDE}\n@layer cinder.components { .cinder-_shared-partial {} }\n`,
      );
      const source = `${LAYER_ORDER_PRELUDE}\n@import '../_internal/shared-partial.css';\n@layer cinder.components { .cinder-example {} }`;
      expect(checkComponentCssSource(source, join(componentDirectory, 'example.css'))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows a private sibling component folder import', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-folder-ok-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      const privateDirectory = join(root, 'src/components/_shared-state');
      mkdirSync(componentDirectory, { recursive: true });
      mkdirSync(privateDirectory, { recursive: true });
      writeFileSync(
        join(privateDirectory, 'shared-state.css'),
        `${LAYER_ORDER_PRELUDE}\n@layer cinder.components { .cinder-_shared-state {} }\n`,
      );
      const source = `${LAYER_ORDER_PRELUDE}\n@import '../_shared-state/shared-state.css';\n@layer cinder.components { .cinder-example {} }`;
      expect(checkComponentCssSource(source, join(componentDirectory, 'example.css'))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a missing private stylesheet target', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      mkdirSync(componentDirectory, { recursive: true });
      const source = `${LAYER_ORDER_PRELUDE}\n@import '../_internal/missing.css';\n@layer cinder.components { .cinder-example {} }`;
      const violations = checkComponentCssSource(source, join(componentDirectory, 'example.css'));
      expect(violations.some((violation) => violation.message.includes('does not resolve'))).toBe(
        true,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a private stylesheet that violates the component CSS contract', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      const internalDirectory = join(root, 'src/components/_internal');
      mkdirSync(componentDirectory, { recursive: true });
      mkdirSync(internalDirectory, { recursive: true });
      writeFileSync(
        join(internalDirectory, 'invalid.css'),
        `${LAYER_ORDER_PRELUDE}\n@layer cinder.components { body { margin: 0; } }`,
      );
      const source = `${LAYER_ORDER_PRELUDE}\n@import '../_internal/invalid.css';\n@layer cinder.components { .cinder-example {} }`;
      const violations = checkComponentCssSource(source, join(componentDirectory, 'example.css'));
      expect(violations.some((violation) => violation.selector === 'body')).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a private stylesheet that imports itself', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-cycle-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      const internalDirectory = join(root, 'src/components/_internal');
      mkdirSync(componentDirectory, { recursive: true });
      mkdirSync(internalDirectory, { recursive: true });
      const privatePath = join(internalDirectory, 'self.css');
      writeFileSync(
        privatePath,
        `${LAYER_ORDER_PRELUDE}\n@import '../_internal/self.css';\n@layer cinder.components { .cinder-example-private {} }`,
      );
      const source = `${LAYER_ORDER_PRELUDE}\n@import '../_internal/self.css';\n@layer cinder.components { .cinder-example {} }`;
      const violations = checkComponentCssSource(source, join(componentDirectory, 'example.css'));
      expect(violations.some((violation) => violation.message.includes('cycle'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects private stylesheets that import each other', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-cycle-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      const internalDirectory = join(root, 'src/components/_internal');
      mkdirSync(componentDirectory, { recursive: true });
      mkdirSync(internalDirectory, { recursive: true });
      writeFileSync(
        join(internalDirectory, 'first.css'),
        `${LAYER_ORDER_PRELUDE}\n@import '../_internal/second.css';\n@layer cinder.components { .cinder-example-first {} }`,
      );
      writeFileSync(
        join(internalDirectory, 'second.css'),
        `${LAYER_ORDER_PRELUDE}\n@import '../_internal/first.css';\n@layer cinder.components { .cinder-example-second {} }`,
      );
      const source = `${LAYER_ORDER_PRELUDE}\n@import '../_internal/first.css';\n@layer cinder.components { .cinder-example {} }`;
      const violations = checkComponentCssSource(source, join(componentDirectory, 'example.css'));
      expect(violations.some((violation) => violation.message.includes('cycle'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects private imports nested inside the component layer', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-private-nested-'));
    try {
      const componentDirectory = join(root, 'src/components/example');
      const internalDirectory = join(root, 'src/components/_internal');
      mkdirSync(componentDirectory, { recursive: true });
      mkdirSync(internalDirectory, { recursive: true });
      writeFileSync(
        join(internalDirectory, 'nested.css'),
        `${LAYER_ORDER_PRELUDE}\n@layer cinder.components { .cinder-example-nested {} }`,
      );
      const source = `${LAYER_ORDER_PRELUDE}\n@layer cinder.components { @import '../_internal/nested.css'; .cinder-example {} }`;
      const violations = checkComponentCssSource(source, join(componentDirectory, 'example.css'));
      expect(violations.some((violation) => violation.message.includes('root level'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows a leaf @import from the family workspace that owns it', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '@lostgradient/form-field/components/form-field/form-field.css';\n@layer cinder.components { .cinder-input { display: flex; } }`;
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
    expect(isSingleComponentLayer(parse(source))).toBe(true);
  });

  it('checks registered same-directory partials as part of their importing sidecar', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-css-split-'));
    try {
      const directory = join(root, 'src/components/select');
      mkdirSync(directory, { recursive: true });
      const file = join(directory, 'select.css');
      const partial = join(directory, 'native-select.css');
      const source = `${LAYER_ORDER_PRELUDE}\n@import './native-select.css';\n@layer cinder.components { .cinder-select {} }`;
      const check = () => checkComponentCssSource(source, file);
      expect(check().some((v) => v.message.includes('does not resolve'))).toBe(true);
      writeFileSync(partial, layered('.cinder-select {}'));
      expect(check()).toEqual([]);
      expect(isSingleComponentLayer(parse(source, { from: file }))).toBe(true);
      writeFileSync(join(directory, 'other.css'), layered('.cinder-select {}'));
      const other = source.replace('native-select', 'other');
      expect(checkComponentCssSource(other, file)).not.toHaveLength(0);
      writeFileSync(partial, '.cinder-select {}');
      expect(check().some((v) => v.file === partial && v.message.includes('wrapper'))).toBe(true);
      writeFileSync(partial, source);
      expect(check().some((v) => v.message.includes('cycle'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows a registered partial only from the family that owns it', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '@lostgradient/radio-group/components/radio-group/radio-indicator.css';\n@layer cinder.components { .cinder-segmented-control {} }`;
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
    expect(isSingleComponentLayer(parse(source))).toBe(true);
    const wrong = source.replace('@lostgradient/radio-group', '@lostgradient/select');
    expect(checkComponentCssSource(wrong, fakePath)).not.toHaveLength(0);
  });

  it('rejects an unregistered family workspace stylesheet', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '@lostgradient/form-field/components/form-field/other.css';\n@layer cinder.components { .cinder-input {} }`;
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.some((v) => v.message.includes('@import'))).toBe(true);
  });

  it('rejects a non-sibling-leaf @import (mismatched dir/basename)', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '../tab/other.css';\n@layer cinder.components { .cinder-tabs { display: flex; } }`;
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.some((v) => v.message.includes('@import'))).toBe(true);
  });

  it('rejects a bare-specifier @import even when shaped like a leaf', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import 'tab/tab.css';\n@layer cinder.components { .cinder-tabs {} }`;
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations.some((v) => v.message.includes('@import'))).toBe(true);
  });

  it('rejects a sibling-leaf @import that follows the layer block (CSS would ignore it)', () => {
    const source = `${layered(`.cinder-tabs {}`)}\n@import '../tab/tab.css';`;
    const violations = checkComponentCssSource(source, tabs);
    expect(violations.some((v) => v.message.includes('must appear BEFORE'))).toBe(true);
  });

  it('handles selector lists', () => {
    const source = layered(`.cinder-button, :root { color: red; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe(':root');
  });

  it('allows data-cinder-* attribute anchors (state-driven scoping)', () => {
    const source = layered(`
      [data-cinder-state='current'] .cinder-steps__marker {
        background: var(--cinder-steps-current-bg);
      }
      [data-cinder-variant='primary'] {
        color: var(--cinder-fg);
      }
    `);
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
  });

  it('does NOT allow non-cinder data-* attribute anchors', () => {
    const source = layered(`[data-state='current'] { color: red; }`);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toContain('data-state');
  });

  it('allows @keyframes stops like from/to/0%/100%', () => {
    const source = layered(`
      @keyframes cinder-spin {
        from { transform: rotate(0); }
        50% { transform: rotate(180deg); }
        to { transform: rotate(360deg); }
      }
      .cinder-spinner { animation: cinder-spin 1s linear infinite; }
    `);
    expect(checkComponentCssSource(source, fakePath)).toEqual([]);
  });

  it('flags root selectors inside @media just like at the top level', () => {
    const source = layered(`
      @media (min-width: 640px) {
        :root { --cinder-foo: 1; }
      }
    `);
    const violations = checkComponentCssSource(source, fakePath);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.selector).toBe(':root');
  });
});

describe('isSingleComponentLayer', () => {
  it('accepts the order prelude plus a single cinder.components block wrapper', () => {
    expect(isSingleComponentLayer(parse(layered(`.cinder-x { color: red; }`)))).toBe(true);
  });

  it('accepts leading comments before the prelude', () => {
    expect(
      isSingleComponentLayer(parse(`/* header */\n${layered(`.cinder-x { color: red; }`)}`)),
    ).toBe(true);
  });

  it('accepts the prelude before sibling-leaf @import statements and the wrapper', () => {
    const source = `${LAYER_ORDER_PRELUDE}\n@import '../tab/tab.css';\n@import '../tab-list/tab-list.css';\n@layer cinder.components { .cinder-tabs {} }`;
    expect(isSingleComponentLayer(parse(source, { from: tabs }))).toBe(true);
  });

  it('rejects a non-sibling-leaf @import outside the wrapper', () => {
    expect(
      isSingleComponentLayer(
        parse(
          `${LAYER_ORDER_PRELUDE}\n@import './tokens.css';\n@layer cinder.components { .cinder-x {} }`,
        ),
      ),
    ).toBe(false);
  });

  it('rejects a bare rule with no wrapper', () => {
    expect(isSingleComponentLayer(parse(`.cinder-x { color: red; }`))).toBe(false);
  });

  it('rejects a rule sitting outside the wrapper', () => {
    expect(isSingleComponentLayer(parse(`${layered(`.cinder-x {}`)}\n.cinder-y {}`))).toBe(false);
  });

  it('rejects the statement form `@layer cinder.components;` (no block body)', () => {
    expect(isSingleComponentLayer(parse(`@layer ${COMPONENT_LAYER_NAME};`))).toBe(false);
  });

  it('rejects a wrapper with a different layer name', () => {
    expect(isSingleComponentLayer(parse(`@layer other { .cinder-x {} }`))).toBe(false);
  });
});

describe('formatViolation', () => {
  it('renders location + message for a selector-bearing violation', () => {
    const [violation] = checkComponentCssSource(layered(`:root { color: red; }`), fakePath);
    expect(violation).toBeDefined();
    const formatted = formatViolation(violation!);
    expect(formatted).toStartWith(`${fakePath}:`);
    expect(formatted).toContain(violation!.message);
  });

  it('renders location + message for a wrapper violation (no selector)', () => {
    // A prelude-bearing fragment with no `@layer cinder.components` wrapper
    // yields exactly the wrapper violation (no selector), isolating it from the
    // missing-prelude violation.
    const violations = checkComponentCssSource(
      `${LAYER_ORDER_PRELUDE}\n.cinder-x { color: red; }`,
      fakePath,
    );
    const violation = violations.find((v) => v.message.includes(`@layer ${COMPONENT_LAYER_NAME}`));
    expect(violation).toBeDefined();
    expect(violation!.selector).toBeUndefined();
    const formatted = formatViolation(violation!);
    expect(formatted).toContain(`@layer ${COMPONENT_LAYER_NAME}`);
  });
});
