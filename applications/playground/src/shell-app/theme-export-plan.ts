/**
 * The export menu's contents and gates (COR-486). Each artifact says exactly what it is, is
 * built only from the checked snapshot, and is blocked with a reason rather than hidden.
 *
 * Gates, per the spec: an invalid source or an accessibility error blocks the normal CSS and
 * portable exports; Needs review findings hold them until acknowledged (an acknowledgement
 * never turns a finding into a pass), while advisories are reported and never hold a file; the
 * source envelope and the validation
 * report are always available, and the source is labeled unvalidated when it is. A base this
 * build does not ship cannot be evaluated, so only its source can leave.
 */

import {
  type ContextProperties,
  renderThemeStylesheet,
  StylesheetError,
} from '@lostgradient/cinder/tokens/runtime';

import { reportFindings } from './theme-check-engine.ts';
import { distinctAcknowledgeable, distinctOfSeverity } from './theme-check-grouping.ts';
import { THEME_CONTEXT_IDS, type ThemeContextId } from './theme-draft-types.ts';
import { envelopeDownload, themeFileSlug } from './theme-envelope.ts';
import { planPortable, type PortablePlan } from './theme-export-portable.ts';
import {
  buildPortabilityReport,
  buildValidationReport,
  type ReportFile,
} from './theme-export-report.ts';
import type { ExportSnapshot } from './theme-export-snapshot.ts';
import { renderTailwindAliases } from './theme-export-tailwind.ts';
import { webFontImports } from './theme-web-fonts.ts';

type ExportKind = 'source' | 'css' | 'tailwind' | 'portable' | 'portable-subset' | 'report';

export type ExportArtifact = {
  kind: ExportKind;
  /** The menu label: what the file is, in plain words. */
  title: string;
  description: string;
  /** A short badge such as `Unvalidated`, or `null`. */
  caveat: string | null;
  files: ReportFile[];
  available: boolean;
  /** Why it is blocked, or `null` when available. */
  blockedReason: string | null;
};

export type ExportPlan = {
  artifacts: ExportArtifact[];
  portable: PortablePlan;
  /** Needs-review findings the user acknowledges to release CSS and DTCG; advisories never hold. */
  acknowledgeable: number;
};

type Block = string | null;

function normalBlock(
  snapshot: ExportSnapshot,
  acknowledged: boolean,
  acknowledgeable: number,
): Block {
  if (!snapshot.baseIsCurrent) {
    return 'This theme was written against a different Cinder base than this build ships, so it cannot be evaluated here. Download its source instead.';
  }
  if (!snapshot.sourceIsValid)
    return 'The theme source is invalid. Fix it, or download the unvalidated source.';
  if (snapshot.readiness === 'blocked-accessibility-errors') {
    // Counted as the checks list and the app bar's badge show them, not once per motion setting.
    const n = distinctOfSeverity(reportFindings(snapshot.report), 'accessibility-error');
    return `${n} accessibility ${n === 1 ? 'error blocks' : 'errors block'} this export. Fix ${n === 1 ? 'it' : 'them'} in Checks, or download the source.`;
  }
  if (acknowledgeable > 0 && !acknowledged) {
    return `${acknowledgeable} ${acknowledgeable === 1 ? 'item needs' : 'items need'} your acknowledgement first. Acknowledging does not make a finding pass.`;
  }
  return null;
}

function stylesheetProperties(snapshot: ExportSnapshot): ContextProperties {
  return Object.fromEntries(
    THEME_CONTEXT_IDS.map((context: ThemeContextId) => {
      const evaluation = snapshot.evaluations[context];
      if (!evaluation.ok) throw new StylesheetError(`${context} did not evaluate.`);
      return [context, Object.fromEntries(evaluation.properties.map((p) => [p.name, p.value]))];
    }),
  ) as Record<ThemeContextId, Record<string, string>>;
}

function cssFile(snapshot: ExportSnapshot): ReportFile {
  const { envelope } = snapshot;
  return {
    // Named after the theme alone (UX audit C6): "cinder-default-7fd54211.cinder-theme.css" read
    // as Cinder's own file. Two names can still give one file name (punctuation is dropped and
    // the slug is cut at 40 characters); the name is what a person recognizes, so it wins.
    filename: `${themeFileSlug(envelope.name)}.css`,
    mime: 'text/css',
    // The theme's Google fonts load first: an @import must come before every rule (UX audit B9).
    text:
      webFontImports(snapshot.webFonts ?? []) +
      renderThemeStylesheet(stylesheetProperties(snapshot), {
        identity: `${envelope.name}, revision ${snapshot.revision}, Cinder ${envelope.base.packageVersion} ${envelope.base.sourceDigest}`,
      }),
  };
}

function tailwindArtifact(snapshot: ExportSnapshot, blockedReason: Block): ExportArtifact {
  const files: ReportFile[] = [];
  if (blockedReason === null) {
    try {
      const maps = stylesheetProperties(snapshot);
      const { envelope } = snapshot;
      const css = renderThemeStylesheet(maps, {
        // The source envelope is lossless theme data and does not encode the editor revision.
        identity: `${envelope.name}, Cinder ${envelope.base.packageVersion} ${envelope.base.sourceDigest}`,
      });
      files.push({
        filename: `${themeFileSlug(envelope.name)}-${envelope.id.slice(0, 8)}.tailwind-theme.css`,
        mime: 'text/css',
        text: `${css}\n${renderTailwindAliases(maps)}`,
      });
    } catch (error) {
      blockedReason =
        error instanceof Error ? error.message : 'The Tailwind stylesheet could not be written.';
    }
  }
  return {
    kind: 'tailwind',
    title: 'Tailwind v4 theme CSS',
    description:
      'Import after Tailwind CSS. Includes the Cinder theme variables for all six contexts and aliases for semantic colors, typography, spacing, radii, and shadows.',
    caveat: null,
    files,
    available: blockedReason === null,
    blockedReason,
  };
}

/** Generate the same checked Tailwind artifact for non-browser callers. */
export function planTailwindExport(
  snapshot: ExportSnapshot,
  acknowledged: boolean,
): ExportArtifact {
  const acknowledgeable = acknowledgeableCount(snapshot);
  return tailwindArtifact(snapshot, normalBlock(snapshot, acknowledged, acknowledgeable));
}

/**
 * The needs-review items the author acknowledges, counted as the checks list
 * shows them: a finding that holds in every motion setting is one item, not three.
 */
function acknowledgeableCount(snapshot: ExportSnapshot): number {
  return distinctAcknowledgeable(reportFindings(snapshot.report));
}

/** Build every artifact for a snapshot. Blocked artifacts carry no files. */
export function planExports(snapshot: ExportSnapshot, acknowledged: boolean): ExportPlan {
  const acknowledgeable = acknowledgeableCount(snapshot);
  const normal = normalBlock(snapshot, acknowledged, acknowledgeable);
  const portable: PortablePlan =
    snapshot.baseIsCurrent && snapshot.sourceIsValid
      ? planPortable(snapshot)
      : {
          documents: [],
          omitted: [],
          recipesNotExported: [],
          metadataStripped: 0,
          sourceTokensIncluded: 0,
        };
  const validated = snapshot.sourceIsValid && snapshot.baseIsCurrent;

  const complete: Block =
    normal ??
    (portable.omitted.length > 0
      ? `${portable.omitted.length} tokens have no faithful DTCG representation (${portable.omitted
          .slice(0, 4)
          .map((o) => o.path)
          .join(
            ', ',
          )}${portable.omitted.length > 4 ? ', ...' : ''}). Export the portable subset to see them listed.`
      : null);

  let cssResult: ReportFile[] = [];
  let cssBlock: Block = normal;
  if (normal === null) {
    try {
      cssResult = [cssFile(snapshot)];
    } catch (error) {
      cssBlock = error instanceof Error ? error.message : 'The stylesheet could not be written.';
    }
  }

  const artifacts: ExportArtifact[] = [
    {
      kind: 'source',
      title: 'Source file',
      description:
        'Lossless: the embedded Cinder base, your overrides and CSS-only edits, aliases intact. A Cinder format, not a standard DTCG document. Re-import it to get this theme back exactly.',
      caveat: validated ? null : 'Unvalidated',
      files: [envelopeDownload(snapshot.envelope)],
      available: true,
      blockedReason: null,
    },
    {
      kind: 'css',
      title: 'Theme CSS',
      description:
        'To use it, load this file after Cinder: import it after @lostgradient/cinder in your application, or link it after Cinder’s stylesheet. It is a stylesheet in the cinder-theme layer for all six contexts: root and descendant [data-theme], reduced motion and forced reduced motion. No reset or component rules. Font availability is environment-dependent.',
      caveat: null,
      files: cssResult,
      available: cssBlock === null,
      blockedReason: cssBlock,
    },
    tailwindArtifact(snapshot, normal),
    {
      kind: 'portable',
      title: 'Portable DTCG documents (complete, 6 files)',
      description:
        'For design tools and token pipelines that read the DTCG format. One DTCG 2025.10 token document per concrete context, named <theme>-<light|dark>-<default|reduced|forced-reduced-motion>.tokens.json. Blocked when any value has no faithful DTCG form.',
      caveat: null,
      files:
        complete === null
          ? portable.documents.map(({ filename, text }) => ({
              filename,
              mime: 'application/json',
              text,
            }))
          : [],
      available: complete === null,
      blockedReason: complete,
    },
    {
      kind: 'portable-subset',
      title: 'Portable subset (6 files and a portability report)',
      description: `The same documents without the tokens that have no faithful DTCG form${
        portable.omitted.length > 0
          ? ` (${portable.omitted.length} omitted, listed in the report)`
          : ''
      }. Nothing stands in for an omitted value.`,
      caveat: 'Subset',
      files:
        normal === null
          ? [
              ...portable.documents.map(({ filename, text }) => ({
                filename,
                mime: 'application/json',
                text,
              })),
              buildPortabilityReport(snapshot, portable),
            ]
          : [],
      available: normal === null,
      blockedReason: normal,
    },
    {
      kind: 'report',
      title: 'Validation report (JSON)',
      description:
        'The exact Cinder base and revision checked, a findings summary, and the limitations that remain.',
      caveat: null,
      files: [buildValidationReport(snapshot, portable)],
      available: true,
      blockedReason: null,
    },
  ];
  return { artifacts, portable, acknowledgeable };
}
