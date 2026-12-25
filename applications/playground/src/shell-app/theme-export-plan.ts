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
import {
  describeContexts,
  distinctAcknowledgeable,
  distinctOfSeverity,
} from './theme-check-grouping.ts';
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

type ExportKind = 'source' | 'css' | 'tailwind' | 'portable' | 'report';

export type ExportArtifact = {
  kind: ExportKind;
  /** The menu label: what the file is, in plain words. */
  title: string;
  /** What the file is for. Code is written between backticks, as in Markdown. */
  description: string;
  /** Particulars most people never need, folded under Details. Code between backticks, too. */
  detail?: string;
  /** A short badge such as `Has errors`, or `null`. */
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

/** `Light mode, reduced motion`, as the checks name a context, to head a file's row. */
function contextTitle(context: ThemeContextId): string {
  const words = describeContexts([context]);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function normalBlock(
  snapshot: ExportSnapshot,
  acknowledged: boolean,
  acknowledgeable: number,
): Block {
  if (!snapshot.baseIsCurrent) {
    return 'This theme was made with an older version of Cinder, and some of its changes don’t fit this one. Update it from the notice above the preview, or download its source.';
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
        filename: `${themeFileSlug(envelope.name)}.tailwind-theme.css`,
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

  const omitted = portable.omitted.map(({ path }) => `\`${path}\``).join(', ');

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
        'Everything needed to bring this theme back exactly: Cinder’s own values, your changes, and the links between tokens. It is a Cinder format, not a standard DTCG document.',
      caveat: validated ? null : 'Has errors',
      files: [envelopeDownload(snapshot.envelope)],
      available: true,
      blockedReason: null,
    },
    {
      kind: 'css',
      title: 'Theme CSS',
      description:
        'A stylesheet in the `cinder-theme` layer. It covers light and dark mode, on the page or on any element with `data-theme`, and reduced motion. It sets variables only, with no reset or component rules. Fonts must be available where the page is shown.',
      caveat: null,
      files: cssResult,
      available: cssBlock === null,
      blockedReason: cssBlock,
    },
    tailwindArtifact(snapshot, normal),
    {
      kind: 'portable',
      title: 'Design tokens (DTCG)',
      description:
        'For design tools that read the DTCG format: a file for each mix of color mode and motion setting.',
      // Some of Cinder's own tokens are CSS that DTCG cannot express, so every theme leaves them out.
      ...(omitted === ''
        ? {}
        : { detail: `DTCG has no way to write ${omitted}, so the files leave them out.` }),
      caveat: null,
      files:
        normal === null
          ? [
              ...portable.documents.map(({ context, filename, text }) => ({
                filename,
                label: contextTitle(context),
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
      title: 'Check results (JSON)',
      description:
        'What the checks found in this theme, which version of Cinder they ran against, and what they do not cover.',
      caveat: null,
      files: [buildValidationReport(snapshot, portable)],
      available: true,
      blockedReason: null,
    },
  ];
  return { artifacts, portable, acknowledgeable };
}
