/**
 * Scale presets for spacing and radius (COR-489, R5). A preset is a multiplier proposal over a
 * Cinder scale: it reads the immutable embedded base's literal values, multiplies each member,
 * and offers the result as ordinary source overrides in the chosen scope. Nothing here is a
 * density modifier; applying a proposal is one `replace` transaction and never edits the base.
 *
 * Membership comes from the catalogue's explicit `scale` metadata. Units, zeros and aliases
 * are preserved: only literal members are written, and every alias or recipe that reads a
 * member is listed as an affected dependent, never silently detached. Locked members cannot be
 * selected, and an existing explicit override is replaced only when its row is selected.
 */

import { AUTHORING_CATALOGUE } from '@lostgradient/cinder/tokens/runtime';

import { catalogueRowByPath, catalogueRows } from './theme-builder-catalogue.ts';
import {
  contextId,
  editableState,
  type EditableState,
  type JsonObject,
  type JsonValue,
  type OverrideScope,
  type ThemeContextId,
  type ThemeEnvelope,
} from './theme-draft-types.ts';
import { getNode, jsonEquals, removeNode, setNode } from './theme-override-tree.ts';
import type { ThemePreviewContext } from './theme-preview-message.ts';
import { isAliasValue, overrideValue, sourcePathOf } from './theme-token-edit.ts';

export type ScalePresetId = 'compact' | 'standard' | 'comfortable';

export const SCALE_PRESETS: readonly { id: ScalePresetId; label: string; factor: number }[] = [
  { id: 'compact', label: 'Compact', factor: 0.75 },
  { id: 'standard', label: 'Standard', factor: 1 },
  { id: 'comfortable', label: 'Comfortable', factor: 1.25 },
];

const MAX_MULTIPLIER = 4;

export const scaleMembers = (scale: string): readonly string[] =>
  AUTHORING_CATALOGUE.scales[scale] ?? [];

/** A multiplier is a finite number from 0 to 4; anything else is named, never clamped. */
export function parseMultiplier(
  text: string,
): { ok: true; factor: number } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
    return { ok: false, message: 'Enter a number from 0 to 4.' };
  }
  const factor = Number(trimmed);
  if (!Number.isFinite(factor) || factor < 0 || factor > MAX_MULTIPLIER) {
    return { ok: false, message: `A multiplier is a finite number from 0 to ${MAX_MULTIPLIER}.` };
  }
  return { ok: true, factor };
}

export type Dimension = { value: number; unit: string };
/**
 * `preset` is a value some preset would write from the same base: a person moving from Rounder to
 * Sharper replaces it as they would no override at all, while a value they typed (`overridden`)
 * waits for Review each value.
 */
type RowStatus = 'new' | 'preset' | 'overridden' | 'applied' | 'locked';

export type ProposalRow = {
  path: string;
  name: string;
  cssProperty: string;
  base: Dimension;
  proposed: Dimension;
  status: RowStatus;
  /** The explicit override at the proposal's scope, when there is one. */
  existing: JsonValue | undefined;
  /** Later layers of the active context that keep overriding this member. */
  laterLayers: readonly OverrideScope[];
  selectable: boolean;
  /** Rows that need no decision start selected: no override to replace, not locked. */
  selectedByDefault: boolean;
};

type SkippedMember = { path: string; kind: 'alias' | 'recipe' };

export type Proposal = {
  scale: string;
  factor: number;
  presetId: ScalePresetId | null;
  scope: OverrideScope;
  context: ThemeContextId;
  baseDigest: string;
  draftRevision: number;
  rows: readonly ProposalRow[];
  /** Aliases and recipes that read a member and follow it; they are never written. */
  dependents: { aliases: readonly string[]; recipes: readonly string[] };
  /** Aliases and recipes inside the scale's group that are not literal members. */
  skipped: readonly SkippedMember[];
};

const round = (value: number): number => Number((value * 1_000_000).toFixed(0)) / 1_000_000;

export function scaleDimension(base: Dimension, factor: number): Dimension {
  return { value: round(base.value * factor), unit: base.unit };
}

function isDimension(value: JsonValue | undefined): value is { value: number; unit: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value['value'] === 'number' &&
    typeof value['unit'] === 'string'
  );
}

const dimensionValue = (dimension: Dimension): JsonObject => ({
  value: dimension.value,
  unit: dimension.unit,
});

type BaseResolver = {
  sets: Record<string, { sources: Array<{ $ref: string }> }>;
  modifiers: Record<string, { contexts: Record<string, Array<{ $ref: string }>> }>;
  resolutionOrder: Array<{ $ref: string }>;
};

const layerCache = new WeakMap<object, Map<string, JsonObject[]>>();

/**
 * The base documents a scope sees, lowest precedence first: the set sources alone for the
 * shared scope, plus the active color mode's layer for a color-mode scope, plus the active
 * motion layer for a motion scope. Overrides are never included. Cached per embedded base.
 */
function baseLayers(
  envelope: ThemeEnvelope,
  scope: OverrideScope,
  context: ThemePreviewContext,
): JsonObject[] {
  const key = `${scope}|${context.colorMode}|${context.motion}`;
  const remembered = layerCache.get(envelope.base)?.get(key);
  if (remembered !== undefined) return remembered;
  const resolver = envelope.base.resolver as unknown as BaseResolver;
  const documents = envelope.base.documents as Record<string, JsonObject>;
  const wanted: Record<string, string | null> = {
    theme: scope === 'shared' ? null : context.colorMode,
    motion: scope === 'reduced' || scope === 'forcedReduced' ? context.motion : null,
  };
  const layers: JsonObject[] = [];
  for (const { $ref } of resolver.resolutionOrder) {
    const [, kind, name] = $ref.split('/');
    if (name === undefined) continue;
    let sources: Array<{ $ref: string }> | undefined;
    if (kind === 'sets') sources = resolver.sets[name]?.sources;
    else if (kind === 'modifiers') {
      const choice = wanted[name];
      if (choice != null) sources = resolver.modifiers[name]?.contexts[choice];
    }
    for (const source of sources ?? []) {
      const document = documents[source.$ref];
      if (document !== undefined) layers.push(document);
    }
  }
  const byKey = layerCache.get(envelope.base) ?? new Map<string, JsonObject[]>();
  byKey.set(key, layers);
  layerCache.set(envelope.base, byKey);
  return layers;
}

/**
 * A member's literal in the base for a scope, following aliases through the same layers. The
 * result never reflects an override, so a proposal always starts from the shipped scale.
 */
export function baseDimension(
  envelope: ThemeEnvelope,
  scope: OverrideScope,
  context: ThemePreviewContext,
  path: string,
): Dimension | undefined {
  const layers = baseLayers(envelope, scope, context);
  let current = path;
  for (let hops = 0; hops < 12; hops += 1) {
    let value: JsonValue | undefined;
    for (const document of layers) {
      const node = getNode(document, current);
      if (typeof node === 'object' && node !== null && !Array.isArray(node) && '$value' in node) {
        value = node['$value'];
      }
    }
    if (!isAliasValue(value)) {
      return isDimension(value) ? { value: value.value, unit: value.unit } : undefined;
    }
    current = value.slice(1, -1);
  }
  return undefined;
}

const MODE_SCOPES: readonly OverrideScope[] = [
  'shared',
  'light',
  'dark',
  'reduced',
  'forcedReduced',
];

/** The override documents that apply after `scope` in the active context, in precedence order. */
function laterScopes(scope: OverrideScope, context: ThemePreviewContext): OverrideScope[] {
  const applicable: OverrideScope[] = ['shared', context.colorMode];
  if (context.motion === 'reduced') applicable.push('reduced');
  if (context.motion === 'forced-reduced-motion') applicable.push('forcedReduced');
  const index = applicable.indexOf(scope);
  return index < 0
    ? []
    : applicable.slice(index + 1).filter((entry) => MODE_SCOPES.includes(entry));
}

/** Every alias and recipe that reads any of `paths`, directly or through other aliases. */
function dependentsOf(paths: readonly string[]): {
  aliases: string[];
  recipes: string[];
} {
  const reached = new Set<string>(paths);
  const aliases: string[] = [];
  const recipes: string[] = [];
  const queue = [...paths];
  while (queue.length > 0) {
    const source = queue.shift()!;
    for (const row of catalogueRows) {
      if (reached.has(row.path)) continue;
      const viaAlias = row.aliases.includes(source);
      const viaRecipe = row.recipeInputs.includes(source);
      if (!viaAlias && !viaRecipe) continue;
      reached.add(row.path);
      if (row.edit === 'recipe' || (viaRecipe && !viaAlias)) recipes.push(row.path);
      else aliases.push(row.path);
      queue.push(row.path);
    }
  }
  return { aliases, recipes };
}

/** Aliases and recipes living in the scale's own group: followers, not members. */
function skippedMembers(scale: string): SkippedMember[] {
  const members = new Set(scaleMembers(scale));
  const group = [...members][0]?.split('.')[0];
  if (group === undefined) return [];
  return catalogueRows
    .filter((row) => row.path.startsWith(`${group}.`) && !members.has(row.path))
    .map((row) => ({ path: row.path, kind: row.edit === 'recipe' ? 'recipe' : 'alias' }));
}

export type ProposalInput = {
  envelope: ThemeEnvelope;
  draftRevision: number;
  context: ThemePreviewContext;
  scope: OverrideScope;
  scale: string;
  factor: number;
};

/**
 * A step's number from its CSS property, `--cinder-space-1-5` being 1.5. A scale named by size
 * words has none and keeps the catalogue's order.
 */
export function stepOf(row: { cssProperty: string }): number | undefined {
  const match = /-(\d+)(?:-(\d+))?$/.exec(row.cssProperty);
  if (match === null) return undefined;
  return Number(match[2] === undefined ? match[1] : `${match[1]}.${match[2]}`);
}

/** A review's rows in the order a person counts them: by step number, the rest as they came. */
export function inStepOrder<Row extends { cssProperty: string }>(rows: readonly Row[]): Row[] {
  return rows.toSorted(
    (first, second) => (stepOf(first) ?? Infinity) - (stepOf(second) ?? Infinity) || 0,
  );
}

/** The proposal for one scale, scope and multiplier. Pure: the same inputs give the same rows. */
export function buildProposal(input: ProposalInput): Proposal {
  const { envelope, context, scope, scale, factor } = input;
  const locked = new Set(envelope.locked ?? []);
  const later = (path: string) =>
    laterScopes(scope, context).filter(
      (entry) => overrideValue(envelope, entry, path) !== undefined,
    );
  const rows: ProposalRow[] = [];
  for (const path of scaleMembers(scale)) {
    const base = baseDimension(envelope, scope, context, path);
    const row = catalogueRowByPath(path);
    if (base === undefined || row === undefined) continue;
    const proposed = scaleDimension(base, factor);
    const existing = overrideValue(envelope, scope, path);
    const status: RowStatus = locked.has(path)
      ? 'locked'
      : existing === undefined
        ? 'new'
        : jsonEquals(existing, dimensionValue(proposed))
          ? 'applied'
          : SCALE_PRESETS.some((preset) =>
                jsonEquals(existing, dimensionValue(scaleDimension(base, preset.factor))),
              )
            ? 'preset'
            : 'overridden';
    rows.push({
      path,
      name: row.name,
      cssProperty: row.cssProperty,
      base,
      proposed,
      status,
      existing,
      laterLayers: later(path),
      selectable: status !== 'locked',
      selectedByDefault: status === 'new' || status === 'preset' || status === 'applied',
    });
  }
  const preset = SCALE_PRESETS.find((entry) => entry.factor === factor);
  return {
    scale,
    factor,
    presetId: preset?.id ?? null,
    scope,
    context: contextId(context),
    baseDigest: envelope.base.sourceDigest,
    draftRevision: input.draftRevision,
    rows,
    dependents: dependentsOf(rows.map((row) => row.path)),
    skipped: skippedMembers(scale),
  };
}

/** A proposal applies only to the base, scope, context and revision it was computed from. */
export function proposalIsStale(
  proposal: Proposal,
  envelope: ThemeEnvelope,
  draftRevision: number,
  context: ThemePreviewContext,
  scope: OverrideScope | null,
): boolean {
  return (
    proposal.baseDigest !== envelope.base.sourceDigest ||
    proposal.draftRevision !== draftRevision ||
    proposal.context !== contextId(context) ||
    proposal.scope !== scope
  );
}

/** The paths a selection may contain: selectable rows only. Locked rows are dropped. */
export function selectableSelection(proposal: Proposal, selected: Iterable<string>): string[] {
  const wanted = new Set(selected);
  return proposal.rows
    .filter((row) => row.selectable && wanted.has(row.path))
    .map((row) => row.path);
}

/**
 * The editable state with the selected rows written at the proposal's scope. A written node
 * keeps the metadata of the override already there and states its `$type`. Writing the values
 * already present returns an equal state, which commits as no change and adds no history entry.
 */
export function applyProposal(
  envelope: ThemeEnvelope,
  proposal: Proposal,
  selected: Iterable<string>,
): EditableState {
  const state = editableState(envelope);
  let tree = state.overrides[proposal.scope];
  for (const path of selectableSelection(proposal, selected)) {
    const row = proposal.rows.find((entry) => entry.path === path)!;
    const sourcePath = sourcePathOf(envelope, path);
    const existing = getNode(tree, sourcePath);
    const base: JsonObject =
      typeof existing === 'object' && existing !== null && !Array.isArray(existing) ? existing : {};
    tree = setNode(tree, sourcePath, {
      ...base,
      ...('$type' in base ? {} : { $type: 'dimension' }),
      $value: dimensionValue(row.proposed),
    });
  }
  return { ...state, overrides: { ...state.overrides, [proposal.scope]: tree } };
}

/**
 * The named preset a scale currently shows in a scope: every member holds exactly that preset's
 * value, through an override or because the value it inherits already is it. Standard is active
 * on an untouched theme (UX audit B7). A partial selection, a custom multiplier or a mix is not
 * a preset.
 */
export function activePreset(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  scope: OverrideScope,
  scale: string,
): ScalePresetId | null {
  for (const preset of SCALE_PRESETS) {
    const proposal = buildProposal({
      envelope,
      draftRevision: 0,
      context,
      scope,
      scale,
      factor: preset.factor,
    });
    const holds = (row: ProposalRow): boolean =>
      row.status === 'applied' ||
      (row.status === 'new' && jsonEquals(dimensionValue(row.base), dimensionValue(row.proposed)));
    if (proposal.rows.length > 0 && proposal.rows.every(holds)) {
      return preset.id;
    }
  }
  return null;
}

/**
 * What each preset is called on a scale. Compact and Comfortable are density words; on corners
 * they read as Sharper and Rounder (UX audit B7).
 */
export function presetLabel(id: ScalePresetId, scale: string): string {
  if (scale === 'radius' && id === 'compact') return 'Sharper';
  if (scale === 'radius' && id === 'comfortable') return 'Rounder';
  return SCALE_PRESETS.find((preset) => preset.id === id)!.label;
}

/**
 * Button's corner tokens, pill-shaped in Cinder (each is radius.full), and the radius step each
 * takes when buttons follow the corner scale (UX audit B8). Linked rather than copied, so every
 * later radius preset reaches buttons too.
 */
const BUTTON_CORNERS: readonly (readonly [button: string, step: string])[] = [
  ['button.radius', 'radius.medium'],
  ['button.radius.xs', 'radius.small'],
  ['button.radius.sm', 'radius.small'],
  ['button.radius.md', 'radius.medium'],
  ['button.radius.lg', 'radius.large'],
];

const buttonCornerNode = (step: string): JsonObject => ({
  $type: 'dimension',
  $value: `{${step}}`,
});

/**
 * The button corners the link may change: a protected one keeps its value, as every other scale
 * and palette operation leaves a protected token alone.
 */
const linkableCorners = (envelope: ThemeEnvelope) => {
  const locked = new Set(envelope.locked ?? []);
  return BUTTON_CORNERS.filter(([button]) => !locked.has(button));
};

/** Whether every unprotected button corner follows its radius step in this scope. */
export function buttonsFollowCorners(envelope: ThemeEnvelope, scope: OverrideScope): boolean {
  const corners = linkableCorners(envelope);
  return (
    corners.length > 0 &&
    corners.every(([button, step]) =>
      jsonEquals(
        getNode(envelope.overrides[scope], sourcePathOf(envelope, button)) ?? null,
        buttonCornerNode(step),
      ),
    )
  );
}

/** The state with button corners linked to the radius steps, or returned to Cinder's pills. */
export function withButtonCorners(
  envelope: ThemeEnvelope,
  state: EditableState,
  scope: OverrideScope,
  follow: boolean,
): EditableState {
  let tree = state.overrides[scope];
  for (const [button, step] of linkableCorners(envelope)) {
    const path = sourcePathOf(envelope, button);
    tree = follow ? setNode(tree, path, buttonCornerNode(step)) : removeNode(tree, path);
  }
  return { ...state, overrides: { ...state.overrides, [scope]: tree } };
}
