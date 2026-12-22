/**
 * Fit a palette proposal to the contrast checks, so a palette from any seed passes them
 * (owner decisions, 2026-12-15).
 *
 * The offset algorithm in `theme-palette-generation.ts` moves every role with the seed and
 * knows nothing about contrast: a green lighter than the shipped blue left accent text under
 * 4.5:1, and a mid-tone green left no label color that reads on the fill, its hover and its
 * pressed state at once. This pass runs on each color mode's evaluated property map, with the
 * proposal applied, and changes as little as it can:
 *
 * - The anchor keeps the seed, unless the seed makes a pairing impossible: a pairing whose
 *   foreground is not free to change (the anchor against a tint of itself), or a free
 *   foreground for which no gray of any lightness passes all its pairings. Then the anchor
 *   keeps its hue and chroma and moves to the nearest lightness where every such pairing can
 *   pass, and the proposal says so.
 * - Each free foreground that still fails takes the remediation search's candidate
 *   (`searchForeground`): the color kept, the lightness moved, every affected pairing passing.
 *
 * A free foreground is a literal color token, not the anchor, not locked and not an alias, on
 * one side of a WCAG pairing the family reaches. Advisory floors are not targets. Nothing here
 * is committed: the result is a proposal the author still applies.
 */

import {
  AUTHORING_CATALOGUE,
  CONTRAST_PAIRINGS,
  type ContrastPairing,
} from '@lostgradient/cinder/tokens/runtime';

import { catalogueRowByPath } from './theme-builder-catalogue.ts';
import { inOutputGamut, largestPassingChroma, type OutputGamut } from './theme-chroma-grid.ts';
import {
  authoredText,
  oklchColor,
  oklchText,
  readDtcgColor,
  type OklchValue,
} from './theme-color-model.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import type { ThemeEnvelope } from './theme-draft-types.ts';
import { roundOklch } from './theme-palette-generation.ts';
import {
  applyPaletteState,
  familyMembers,
  overrideOf,
  PALETTE_COLOR_MODES,
  type PaletteColorMode,
  type PaletteProposal,
  type RoleProposal,
} from './theme-palette-proposal.ts';
import {
  affectedPairings,
  candidateCss,
  lightnessOrder,
  measureAffected,
  readersOf,
  searchForeground,
  type RemediationCandidate,
} from './theme-remediation.ts';
import { defaultThemeEvaluator } from './theme-runtime-evaluator.ts';
import { editorMode, literalValueOf } from './theme-token-edit.ts';

/** Recorded in the proposal beside the generation algorithm's version. */
const PALETTE_CONTRAST_VERSION = 'palette-contrast-fit/1';

const PATH_BY_PROPERTY = new Map(
  AUTHORING_CATALOGUE.records.map((record) => [record.cssProperty, record.path] as const),
);
const propertyOf = (path: string): string | undefined => catalogueRowByPath(path)?.cssProperty;

/** WCAG pairings only: an advisory floor is reported, never a reason to move a color. */
const ERROR_PAIRINGS = CONTRAST_PAIRINGS.filter((pairing) => pairing.scope !== 'cinder-advisory');

type Properties = Record<string, string>;

const passes = (pairing: ContrastPairing, properties: Properties, mode: PaletteColorMode) =>
  measureAffected(pairing, properties, mode).status === 'pass';

/** Grays from black to white in 0.05 steps: the lightest and darkest labels a fill can carry. */
const GRAYS = Array.from({ length: 21 }, (_, step) => `oklch(${step / 20} 0 0)`);

/** The anchor lightnesses tried, in 0.005 steps: fine enough to stay close, few enough to be quick. */
const ANCHOR_STEP = 200;

type ModeInput = {
  mode: PaletteColorMode;
  envelope: ThemeEnvelope;
  properties: Properties;
  family: PaletteProposal['family'];
  anchorPath: string;
  locked: ReadonlySet<string>;
  gamut: OutputGamut;
  /** False when the anchor keeps the author's own override, which the palette will not replace. */
  anchorMayMove: boolean;
};

/** Whether a token may be rewritten in this mode: a literal, editable, unlocked color. */
function isFree(input: ModeInput, path: string | undefined): path is string {
  if (path === undefined || path === input.anchorPath || input.locked.has(path)) return false;
  const row = catalogueRowByPath(path);
  if (row === undefined || editorMode(row, input.envelope, input.mode) !== 'literal') return false;
  const context = { colorMode: input.mode, motion: 'default' as const };
  return readDtcgColor(literalValueOf(input.envelope, context, path)) !== null;
}

type Plan = {
  /** Each free foreground and every error pairing it is measured in. */
  free: Map<string, ContrastPairing[]>;
  /**
   * What the anchor's lightness decides: the pairings it reaches whose foreground nothing may
   * change, and the free foregrounds with a pairing it reaches. A pairing the anchor does not
   * reach cannot be helped by moving it, so it never sends the search looking.
   */
  anchorFixed: ContrastPairing[];
  anchorFree: Map<string, ContrastPairing[]>;
};

function planFor(input: ModeInput): Plan {
  const readers = new Set<string>();
  for (const member of familyMembers(input.family)) {
    const property = propertyOf(member.path);
    if (property !== undefined)
      for (const name of readersOf(input.properties, property)) readers.add(name);
  }
  const anchorProperty = propertyOf(input.anchorPath);
  const anchorReaders =
    anchorProperty === undefined ? new Set<string>() : readersOf(input.properties, anchorProperty);
  const reachesAnchor = (pairing: ContrastPairing) =>
    affectedPairings([pairing], anchorReaders).length > 0;
  const plan: Plan = { free: new Map(), anchorFixed: [], anchorFree: new Map() };
  for (const pairing of affectedPairings(ERROR_PAIRINGS, readers)) {
    if (isFree(input, PATH_BY_PROPERTY.get(pairing.foreground))) {
      const list = plan.free.get(pairing.foreground) ?? [];
      list.push(pairing);
      plan.free.set(pairing.foreground, list);
    } else if (reachesAnchor(pairing)) {
      plan.anchorFixed.push(pairing);
    }
  }
  for (const [property, pairings] of plan.free) {
    if (pairings.some(reachesAnchor)) plan.anchorFree.set(property, pairings);
  }
  return plan;
}

/**
 * Whether every pairing the anchor decides can pass with it: the fixed ones as they are, and
 * each free foreground with some gray. Contrast against a fill peaks at black or white, so a
 * coarse ladder of grays answers whether any label can work.
 */
function feasible(plan: Plan, properties: Properties, mode: PaletteColorMode): boolean {
  if (!plan.anchorFixed.every((pairing) => passes(pairing, properties, mode))) return false;
  for (const [property, pairings] of plan.anchorFree) {
    const reachable = GRAYS.some((gray) => {
      const candidate = { ...properties, [property]: gray };
      return pairings.every((pairing) => passes(pairing, candidate, mode));
    });
    if (!reachable) return false;
  }
  return true;
}

type ModeFit = {
  /** The anchor's new value, when the seed's own lightness could not pass. */
  anchor: OklchValue | null;
  /** Free foregrounds rewritten, by token path. */
  rewritten: Map<string, RemediationCandidate>;
};

/** Thrown when the proposal being fitted is no longer the one on screen. */
export class PaletteFitCancelled extends Error {}

/**
 * Give the page a turn between pieces of work: the fit takes up to a few seconds, and typing
 * in the seed field must not freeze while it runs. A superseded fit stops here.
 */
async function pause(isCurrent: () => boolean): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (!isCurrent()) throw new PaletteFitCancelled('A newer palette proposal replaced this one.');
}

/** The anchor at the nearest lightness that keeps every pairing passable, or `null`. */
async function nudgedAnchor(
  input: ModeInput,
  plan: Plan,
  seed: OklchValue,
  isCurrent: () => boolean,
): Promise<OklchValue | null> {
  const property = propertyOf(input.anchorPath);
  if (property === undefined) return null;
  const onGrid = (value: number) =>
    Math.abs(value * ANCHOR_STEP - Math.round(value * ANCHOR_STEP)) < 1e-9;
  let tried = 0;
  for (const lightness of lightnessOrder(seed.l)) {
    if (!onGrid(lightness)) continue;
    tried += 1;
    if (tried % 8 === 0) await pause(isCurrent);
    const reduction = largestPassingChroma(lightness, seed.h, seed.c, input.gamut, (candidate) =>
      inOutputGamut(roundOklch({ ...candidate, h: seed.h }), input.gamut),
    );
    if (reduction === null) continue;
    const value = {
      ...roundOklch({ l: lightness, c: reduction.chroma, h: seed.h }),
      alpha: seed.alpha,
    };
    const properties = { ...input.properties, [property]: oklchText(value) };
    if (feasible(plan, properties, input.mode)) return value;
  }
  return null;
}

async function fitMode(
  input: ModeInput,
  seed: OklchValue,
  isCurrent: () => boolean,
): Promise<ModeFit> {
  const plan = planFor(input);
  const properties = { ...input.properties };
  let anchor: OklchValue | null = null;
  if (input.anchorMayMove && !feasible(plan, properties, input.mode)) {
    anchor = await nudgedAnchor(input, plan, seed, isCurrent);
    const property = propertyOf(input.anchorPath);
    if (anchor !== null && property !== undefined) properties[property] = oklchText(anchor);
  }
  const rewritten = new Map<string, RemediationCandidate>();
  const unrepairable = new Set<string>();
  // Each repair can only make its own pairings pass; one per free foreground is enough, and
  // the bound keeps a pathological theme from looping.
  for (let round = 0; round <= plan.free.size; round += 1) {
    const failing = [...plan.free].find(
      ([property, pairings]) =>
        !unrepairable.has(property) &&
        pairings.some((pairing) => !passes(pairing, properties, input.mode)),
    );
    if (failing === undefined) break;
    await pause(isCurrent);
    const [property, pairings] = failing;
    const finding = pairings.find((pairing) => !passes(pairing, properties, input.mode))!;
    const searchInput = {
      property,
      properties,
      pairings: CONTRAST_PAIRINGS,
      findingPairingId: finding.id,
      theme: input.mode,
      gamut: input.gamut,
    };
    const background = defaultThemeEvaluator();
    const search = background.searchForeground
      ? await background.searchForeground(searchInput)
      : searchForeground(searchInput);
    if (!isCurrent()) throw new PaletteFitCancelled('A newer palette proposal replaced this one.');
    if (!search.ok) {
      unrepairable.add(property);
      continue;
    }
    properties[property] = candidateCss(search.candidate);
    rewritten.set(PATH_BY_PROPERTY.get(property)!, search.candidate);
  }
  return { anchor, rewritten };
}

function addedRole(
  envelope: ThemeEnvelope,
  mode: PaletteColorMode,
  path: string,
  value: RemediationCandidate,
): RoleProposal {
  const row = catalogueRowByPath(path);
  const current = readDtcgColor(
    literalValueOf(envelope, { colorMode: mode, motion: 'default' }, path),
  );
  return {
    key: `${mode}:${path}`,
    path,
    name: row?.name ?? path,
    role: 'label',
    anchor: false,
    colorMode: mode,
    baseline: { l: value.l, c: value.c, h: value.h, alpha: value.alpha },
    proposed: oklchColor(value),
    proposedText: oklchText(value),
    originalSpace: current?.colorSpace ?? 'unknown',
    originalText: current === null ? 'not a literal color' : authoredText(current),
    alpha: value.alpha,
    reducedFromChroma: null,
    override: overrideOf(envelope, mode, path),
    skipped: null,
    contrastNote: 'Added so it reads on the new colors.',
  };
}

/**
 * The proposal fitted to the contrast checks in both color modes. `revision` is only passed
 * to the evaluator, which keys its cache by envelope object. When `isCurrent` turns false the
 * fit stops with `PaletteFitCancelled`.
 */
export async function fitPaletteToContrast(input: {
  proposal: PaletteProposal;
  envelope: ThemeEnvelope;
  includeOverrides: ReadonlySet<string>;
  locked: ReadonlySet<string>;
  evaluator: ThemeEvaluator;
  revision: number;
  isCurrent?: () => boolean;
}): Promise<PaletteProposal> {
  const { proposal } = input;
  const isCurrent = input.isCurrent ?? (() => true);
  const members = familyMembers(proposal.family);
  const anchorPath = members.find((member) => member.anchor)?.path;
  if (anchorPath === undefined) return proposal;
  const applied: ThemeEnvelope = {
    ...input.envelope,
    ...applyPaletteState(input.envelope, proposal, {
      modes: new Set(PALETTE_COLOR_MODES),
      includeOverrides: input.includeOverrides,
    }),
  };
  const modes = { ...proposal.modes };
  for (const mode of PALETTE_COLOR_MODES) {
    const evaluation = await input.evaluator.evaluate(applied, input.revision, `${mode}/default`);
    if (!isCurrent()) throw new PaletteFitCancelled('A newer palette proposal replaced this one.');
    if (!evaluation.ok) continue;
    const anchorRole = proposal.modes[mode].find((role) => role.anchor);
    if (anchorRole === undefined) continue;
    // A locked anchor, or one whose own override is kept, stays exactly as it is; the other
    // roles are still fitted around it.
    const anchorMayMove =
      anchorRole.skipped === null &&
      (anchorRole.override === null || input.includeOverrides.has(anchorRole.key));
    const [l, c, h] = anchorRole.proposed.components as [number, number, number];
    const fit = await fitMode(
      {
        mode,
        envelope: applied,
        properties: Object.fromEntries(
          evaluation.properties.map(({ name, value }) => [name, value]),
        ),
        family: proposal.family,
        anchorPath,
        locked: input.locked,
        gamut: proposal.gamut,
        anchorMayMove,
      },
      { l, c, h, alpha: anchorRole.alpha },
      isCurrent,
    );
    const roles = proposal.modes[mode].map((role): RoleProposal => {
      if (role.anchor && fit.anchor !== null) {
        return {
          ...role,
          proposed: oklchColor(fit.anchor),
          proposedText: oklchText(fit.anchor),
          contrastNote: `Lightness moved from your ${role.proposedText} so labels and rings on it pass the contrast checks.`,
        };
      }
      const rewrite = fit.rewritten.get(role.path);
      if (rewrite === undefined || role.skipped !== null) return role;
      return {
        ...role,
        proposed: oklchColor(rewrite),
        proposedText: oklchText(rewrite),
        contrastNote: 'Lightness moved so it passes the contrast checks.',
      };
    });
    for (const [path, value] of fit.rewritten) {
      if (!roles.some((role) => role.path === path))
        roles.push(addedRole(applied, mode, path, value));
    }
    modes[mode] = roles;
  }
  return { ...proposal, version: `${proposal.version}+${PALETTE_CONTRAST_VERSION}`, modes };
}
