/**
 * A per-stylesheet index of the rules that can declare `direction`, used so
 * the expensive direction walk in `text-direction-css.ts` visits only the
 * branches of a sheet that lead to a `direction` declaration.
 *
 * ## Why
 *
 * `matchesDirectionStyleRule` has exactly one way to return `true`: a
 * `CSSStyleRule` whose `style.direction` is truthy AND whose selector matches
 * the element. Every other branch is recursion — into `@import`ed sheets,
 * native nesting, `@scope`, and conditional at-rules — that must eventually
 * reach that same check. So a rule whose subtree declares `direction` nowhere
 * can never contribute a match, and pruning it is behavior-preserving by
 * construction.
 *
 * That matters because the walk it prunes is not cheap. It resolves nested
 * selectors, evaluates `@scope` roots and limits, and runs media and
 * container-query conditions — per element, per ancestor, per call. Two
 * measurements drove this module:
 *
 * - A consuming app whose CSS declares no `direction` at all walked a
 *   179-sheet / 7651-rule document about 42 times per `Dropdown` mount, ~370ms
 *   (stevekinney/cinder#1262). Skipping whole direction-free sheets fixed that.
 * - The Cinder playground's theme builder loads `components.css` through an
 *   `@import`: 20,421 rules, 10 of which declare `direction`. A whole-sheet
 *   skip cannot help a sheet that declares `direction` somewhere, so every
 *   query walked all 20,421 rules, about 300ms per menu open. Keeping only the
 *   branches that lead to those 10 rules makes each query visit a handful.
 *
 * ## The index
 *
 * {@link directionRules} returns a sheet's top-level rules pruned to the ones
 * whose subtree declares `direction`, plus every `@import` rule (an imported
 * sheet is indexed on its own, under its own key, because it loads
 * asynchronously). {@link directionChildren} returns the same pruning for a
 * rule's nested rules. The walk uses both in place of the live `cssRules`
 * lists; a rule the index never saw (an unreadable branch) falls back to the
 * live list.
 *
 * ## Cache validity
 *
 * Entries are keyed by stylesheet object and validated against the sheet's
 * top-level rule count, which changes on any `insertRule`/`deleteRule`:
 *
 * - A **constructed** stylesheet (`new CSSStyleSheet()`: no `ownerNode` and no
 *   `ownerRule`) is also validated by the identity of each top-level rule,
 *   because `replace()`/`replaceSync()` can swap its whole contents without
 *   moving the count.
 * - An `@import`ed sheet has an `ownerRule` and no `ownerNode`. It is indexed
 *   like a document sheet, so it gains its rules when it finishes loading.
 * - A sheet whose CSSOM is unreadable (cross-origin) gets no entry:
 *   {@link directionRules} returns `null` and the caller runs its own guarded
 *   walk over the live sheet.
 *
 * Three mutations a rule-count key cannot observe remain, all on a
 * non-constructed sheet: an in-place declaration edit
 * (`rule.style.direction = 'rtl'`), a `deleteRule` + `insertRule` pair between
 * two queries that lands on the same count, and an `insertRule` into a nested
 * grouping rule. Detecting them would mean re-reading every rule on every
 * query, which is the cost this module exists to avoid. All three are covered
 * by `invalidatePortalDirection()`, the library's public hook for "a CSSOM edit
 * that emits no DOM mutation", which clears this index through
 * {@link resetDirectionStyleSheetIndex}.
 */

interface SheetIndexEntry {
  /** Top-level rule count the entry was computed from. */
  readonly ruleCount: number;
  /** The top-level rules themselves, kept only for a constructed sheet. */
  readonly topLevel: readonly CSSRule[] | null;
  /** Top-level rules whose subtree declares `direction`, and every `@import`. */
  readonly rules: readonly CSSRule[];
}

let sheetIndex = new WeakMap<CSSStyleSheet, SheetIndexEntry>();
let childIndex = new WeakMap<CSSRule, readonly CSSRule[]>();

/** Drops every cached entry. Exported for tests and for consumers that edit CSSOM declarations in place. */
export function resetDirectionStyleSheetIndex(): void {
  // A WeakMap has no clear(); swapping in a fresh map is the equivalent.
  sheetIndex = new WeakMap<CSSStyleSheet, SheetIndexEntry>();
  childIndex = new WeakMap<CSSRule, readonly CSSRule[]>();
}

/**
 * The top-level rules of `sheet` the direction walk must visit: those whose
 * subtree declares `direction`, and every `@import`. `null` when the sheet's
 * CSSOM is unreadable, so the caller walks it with its own guards.
 */
export function directionRules(sheet: CSSStyleSheet): readonly CSSRule[] | null {
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    return null;
  }

  const isConstructed =
    Reflect.get(sheet, 'ownerNode') == null && Reflect.get(sheet, 'ownerRule') == null;
  const cached = sheetIndex.get(sheet);
  if (cached !== undefined && cached.ruleCount === rules.length) {
    if (cached.topLevel === null || sameRules(cached.topLevel, rules)) return cached.rules;
  }

  const topLevel = Array.from(rules);
  const pruned = pruneRules(topLevel);
  sheetIndex.set(sheet, {
    ruleCount: topLevel.length,
    topLevel: isConstructed ? topLevel : null,
    rules: pruned,
  });
  return pruned;
}

/**
 * The nested rules of `rule` the direction walk must visit, or `undefined`
 * when the index never read them (the caller then reads the live list).
 */
export function directionChildren(rule: CSSRule): readonly CSSRule[] | undefined {
  return childIndex.get(rule);
}

/**
 * Whether `sheet` declares `direction` on any rule in its tree — including
 * inside nesting, `@scope`, conditional at-rules, and `@import`ed sheets.
 *
 * Permissive on purpose: anything it cannot read is reported as `true` and
 * left for the caller's full (already guarded) walk. It also ignores whether a
 * conditional rule is currently active, because the caller evaluates that.
 */
export function styleSheetDeclaresDirection(sheet: CSSStyleSheet): boolean {
  const rules = directionRules(sheet);
  if (rules === null) return true;
  return rules.some((rule) => rule.type !== 3 || importedSheetDeclaresDirection(rule));
}

function importedSheetDeclaresDirection(rule: CSSRule): boolean {
  const imported: unknown = Reflect.get(rule, 'styleSheet');
  if (!(imported instanceof CSSStyleSheet)) return false;
  return styleSheetDeclaresDirection(imported);
}

function sameRules(previous: readonly CSSRule[], current: CSSRuleList): boolean {
  for (let index = 0; index < previous.length; index++) {
    if (previous[index] !== current[index]) return false;
  }
  return true;
}

/** Keep the rules whose subtree declares `direction`, recording each kept rule's pruned children. */
function pruneRules(rules: Iterable<CSSRule>): CSSRule[] {
  const kept: CSSRule[] = [];
  for (const rule of rules) {
    // An imported sheet is indexed under its own key when the walk reaches it.
    if (rule.type === 3) {
      kept.push(rule);
      continue;
    }

    const declares = ruleDeclaresDirection(rule);
    if (!('cssRules' in rule)) {
      if (declares) kept.push(rule);
      continue;
    }

    let nested: unknown;
    try {
      nested = Reflect.get(rule, 'cssRules');
    } catch {
      // An unreadable branch might declare direction: keep it, unindexed, so
      // the walk reads it live under its own guards.
      kept.push(rule);
      continue;
    }
    const children = isRuleCollection(nested) ? pruneRules(Array.from(nested)) : [];
    if (declares || children.length > 0) {
      childIndex.set(rule, children);
      kept.push(rule);
    }
  }
  return kept;
}

function isRuleCollection(value: unknown): value is CSSRuleList | Iterable<CSSRule> {
  if (typeof CSSRuleList !== 'undefined' && value instanceof CSSRuleList) return true;
  if (Array.isArray(value)) return true;
  if (typeof value !== 'object' || value === null) return false;
  return typeof Reflect.get(value, Symbol.iterator) === 'function';
}

// Mirrors `isCssStyleRule` in text-direction-css-primitives.ts: a style rule is
// the only rule kind whose `direction` the walk can ever act on, and it is
// identified by having both a `style` object and a string `selectorText`.
function ruleDeclaresDirection(rule: CSSRule): boolean {
  const style: unknown = Reflect.get(rule, 'style');
  return (
    typeof style === 'object' &&
    style !== null &&
    typeof Reflect.get(rule, 'selectorText') === 'string' &&
    Boolean(Reflect.get(style, 'direction'))
  );
}
