/**
 * Pick mode in the preview frame (UX audit B12): while it is on, a click on the preview, or Enter
 * on the part that has focus, names the tokens that part reads instead of acting on it. The names
 * come from the CSS rules that match the part, read from the frame's own style sheets: every
 * `var(--cinder-*)` a matching rule uses, nearest element first, up to the control or component
 * it belongs to. Only names the frame accepts as public Cinder properties are reported; the
 * builder looks each one up in its catalogue again before it lists it.
 *
 * The outline on the part under the pointer uses fixed colors, as the change marks do, so a theme
 * can never hide it.
 */

import { MAX_PICKED_PROPERTIES } from './theme-preview-message.ts';

const VARIABLE = /var\(\s*(--cinder-[a-z0-9]+(?:-[a-z0-9]+)*)/g;
const TARGET_ATTRIBUTE = 'data-theme-preview-pick-target';
const ACTIVE_ATTRIBUTE = 'data-theme-preview-picking';
const STYLE_ID = 'theme-preview-pick-style';
/** A part this far above the one clicked is no longer the part that was meant. */
const MOST_LEVELS = 6;
const CONTROL = 'button, a[href], input, select, textarea, [role], [tabindex]';

// Checked by shape, not `instanceof`: the rules belong to the frame's own window.
function isStyleRule(rule: CSSRule): rule is CSSStyleRule {
  return 'selectorText' in rule;
}

function isMediaRule(rule: CSSRule): rule is CSSMediaRule {
  return 'media' in rule && 'cssRules' in rule;
}

function isImportRule(rule: CSSRule): rule is CSSImportRule {
  return 'styleSheet' in rule;
}

function isGroupingRule(rule: CSSRule): rule is CSSGroupingRule {
  return 'cssRules' in rule;
}

function styleRules(rules: CSSRuleList, view: Window, into: CSSStyleRule[]): void {
  for (const rule of Array.from(rules)) {
    if (isStyleRule(rule)) {
      into.push(rule);
      if (rule.cssRules.length > 0) styleRules(rule.cssRules, view, into);
    } else if (isMediaRule(rule)) {
      if (view.matchMedia(rule.media.mediaText).matches) styleRules(rule.cssRules, view, into);
    } else if (isImportRule(rule)) {
      // Cinder's own sheets arrive through @import.
      const sheet = rule.styleSheet;
      if (
        sheet !== null &&
        (rule.media.mediaText === '' || view.matchMedia(rule.media.mediaText).matches)
      ) {
        styleRules(sheet.cssRules, view, into);
      }
    } else if (isGroupingRule(rule)) {
      styleRules(rule.cssRules, view, into);
    }
  }
}

function allStyleRules(document: Document): CSSStyleRule[] {
  const view = document.defaultView;
  if (view === null) return [];
  const rules: CSSStyleRule[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      styleRules(sheet.cssRules, view, rules);
    } catch {
      // A sheet from another origin cannot be read; the preview serves its own.
    }
  }
  return rules;
}

/** The elements a pick reads, from the one clicked up to the control or component it is in. */
function pickPath(element: Element, stage: Element): Element[] {
  const path: Element[] = [];
  for (
    let node: Element | null = element;
    node !== null && node !== stage && path.length < MOST_LEVELS;
    node = node.parentElement
  ) {
    path.push(node);
    if (node.matches(CONTROL)) break;
    if ([...node.classList].some((name) => name.startsWith('cinder-') && !name.includes('__'))) {
      break;
    }
  }
  return path;
}

/**
 * The public properties the rules matching `element` (and the part it belongs to) read. Later
 * rules lead, since they win: a primary button names its accent before the plain button's fill.
 */
function tokensUsedBy(element: Element, stage: Element, allowed: ReadonlySet<string>): string[] {
  const rules = allStyleRules(element.ownerDocument).toReversed();
  const found = new Set<string>();
  for (const node of pickPath(element, stage)) {
    const declarations = [node.getAttribute('style') ?? ''];
    for (const rule of rules) {
      let matches = false;
      try {
        matches = node.matches(rule.selectorText);
      } catch {
        // A selector this engine cannot match (a pseudo-element) names nothing here.
      }
      if (matches) declarations.push(rule.style.cssText);
    }
    for (const text of declarations) {
      for (const [, name] of text.matchAll(VARIABLE)) {
        if (name !== undefined && allowed.has(name)) found.add(name);
      }
    }
  }
  return [...found].slice(0, MAX_PICKED_PROPERTIES);
}

const KINDS: Readonly<Record<string, string>> = {
  button: 'Button',
  a: 'Link',
  input: 'Field',
  select: 'Select',
  textarea: 'Text area',
};

/** What was picked, in a few words: its kind and its own words. */
function describePicked(element: Element): string {
  const control = element.closest(CONTROL) ?? element;
  const tag = control.tagName.toLowerCase();
  const kind = Object.hasOwn(KINDS, tag) ? KINDS[tag]! : 'This part';
  const words = (control.getAttribute('aria-label') ?? control.textContent ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  if (words === '') return kind;
  return `${kind} “${words.length > 40 ? `${words.slice(0, 39)}…` : words}”`;
}

export type PickMode = { set: (active: boolean) => void; dispose: () => void };

/** Body children that are the page's machinery, never a portaled layer of the preview. */
const NOT_A_LAYER = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'NOSCRIPT']);

export function startPickMode(options: {
  document: Document;
  allowed: ReadonlySet<string>;
  onPicked: (input: { properties: string[]; description: string }) => void;
  /** Escape in the frame: the builder turns pick mode off. */
  onCancel: () => void;
}): PickMode {
  const { document } = options;
  let active = false;
  let target: Element | null = null;

  const outline = (next: Element | null): void => {
    target?.removeAttribute(TARGET_ATTRIBUTE);
    target = next;
    target?.setAttribute(TARGET_ATTRIBUTE, '');
  };
  const stage = (): Element | null => document.querySelector('main.stage');
  /**
   * The part of the preview a node belongs to: the stage, or a layer Cinder portaled to the body
   * (a popover, menu or tooltip opened in the preview), which the preview themes as well.
   */
  const regionOf = (node: EventTarget | null): Element | null => {
    const root = stage();
    if (root === null || !(node instanceof Element)) return null;
    if (root.contains(node)) return node === root ? null : root;
    let layer: Element | null = node;
    while (layer !== null && layer.parentElement !== document.body) layer = layer.parentElement;
    if (layer === null || layer.contains(root) || NOT_A_LAYER.has(layer.tagName)) return null;
    return layer;
  };
  const inStage = (node: EventTarget | null): Element | null =>
    regionOf(node) === null ? null : (node as Element);
  const pick = (element: Element): void => {
    const region = regionOf(element);
    if (region === null) return;
    options.onPicked({
      properties: tokensUsedBy(element, region, options.allowed),
      description: describePicked(element),
    });
  };

  // Every press is caught before the part sees it, so nothing opens, submits or navigates.
  const swallow = (event: Event): void => {
    if (inStage(event.target) === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onClick = (event: MouseEvent): void => {
    const element = inStage(event.target);
    if (element === null) return;
    swallow(event);
    pick(element);
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      options.onCancel();
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const element = inStage(document.activeElement);
    if (element === null) return;
    swallow(event);
    outline(element);
    pick(element);
  };
  const onOver = (event: PointerEvent): void => outline(inStage(event.target));
  const onFocus = (event: FocusEvent): void => outline(inStage(event.target));

  const listeners = [
    ['pointerdown', swallow],
    ['mousedown', swallow],
    ['pointerup', swallow],
    ['mouseup', swallow],
    ['click', onClick],
    ['keydown', onKeydown],
    ['pointerover', onOver],
    ['focusin', onFocus],
  ] as const;

  const set = (next: boolean): void => {
    if (next === active) return;
    active = next;
    if (active) {
      if (document.getElementById(STYLE_ID) === null) {
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `[${TARGET_ATTRIBUTE}] { outline: 2px dashed #db2777 !important; outline-offset: 2px !important; }
:root[${ACTIVE_ATTRIBUTE}] main.stage, :root[${ACTIVE_ATTRIBUTE}] main.stage * { cursor: crosshair !important; }`;
        document.head.append(style);
      }
      document.documentElement.setAttribute(ACTIVE_ATTRIBUTE, '');
      for (const [type, listener] of listeners) {
        document.addEventListener(type, listener as EventListener, true);
      }
    } else {
      document.documentElement.removeAttribute(ACTIVE_ATTRIBUTE);
      outline(null);
      for (const [type, listener] of listeners) {
        document.removeEventListener(type, listener as EventListener, true);
      }
    }
  };

  return { set, dispose: () => set(false) };
}
