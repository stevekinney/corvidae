/**
 * The token pairing table: which foreground token is painted on which background token, how
 * the pairing is classified, and which rule scope owns its threshold.
 *
 * It is declarative data. The Cinder contrast suites and the theme builder's accessibility
 * engine both read it, so a pairing is added in one place. A pairing names CSS custom
 * properties because that is what a context's property map is keyed by; the registry maps them
 * to token paths.
 */

import {
  DECORATIVE_BORDER,
  FAINT_BORDER,
  NEUTRAL_STATUS_BORDER,
  STRUCTURAL_BORDER,
  STRUCTURAL_MUTED_BORDER,
  STRUCTURAL_STRONG_BORDER,
  type ContrastClassification,
} from './thresholds.ts';

/** `wcag` pairings set a normative threshold; `cinder-advisory` ones are Cinder's stricter floors. */
export type PairingScope = 'wcag' | 'cinder-advisory';

export type PairingGroup =
  | 'text'
  | 'accent'
  | 'status'
  | 'severity'
  | 'terminal'
  | 'focus'
  | 'control-border'
  | 'chart'
  | 'decorative-border'
  | 'polarity'
  | 'disabled';

export type ContrastPairing = {
  /** Stable across releases; findings key on it. */
  id: string;
  group: PairingGroup;
  classification: ContrastClassification;
  scope: PairingScope;
  /** WCAG success criterion the pairing is evidence for, when it has one. */
  criterion: '1.4.3' | '1.4.11' | null;
  foreground: string;
  background: string;
  /** What a translucent background is painted over. Required when `background` has alpha. */
  backdrop?: string;
  /** A number property multiplying the foreground's alpha (the disabled opacity). */
  opacity?: string;
  /** Cinder's floor for an advisory pairing. WCAG pairings take theirs from the classification. */
  advisoryFloor?: number;
  description: string;
};

export const SURFACE_PROPERTIES = [
  '--cinder-surface-canvas',
  '--cinder-surface',
  '--cinder-surface-raised',
  '--cinder-surface-inset',
] as const;

const SURFACE_LABELS: Record<(typeof SURFACE_PROPERTIES)[number], string> = {
  '--cinder-surface-canvas': 'canvas',
  '--cinder-surface': 'surface',
  '--cinder-surface-raised': 'raised',
  '--cinder-surface-inset': 'inset',
};

export const STATUSES = ['info', 'success', 'warning', 'danger'] as const;
export const ANSI_COLORS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'bright-black',
  'bright-red',
  'bright-green',
  'bright-yellow',
  'bright-blue',
  'bright-magenta',
  'bright-cyan',
  'bright-white',
] as const;
export const CHART_SERIES_COUNT = 8;

const onSurfaces = (
  idPrefix: string,
  foreground: string,
  base: Omit<ContrastPairing, 'id' | 'foreground' | 'background' | 'backdrop' | 'description'>,
  description: string,
): ContrastPairing[] =>
  SURFACE_PROPERTIES.map((surface) => ({
    ...base,
    id: `${idPrefix}:${SURFACE_LABELS[surface]}`,
    foreground,
    background: surface,
    description: `${description} on ${SURFACE_LABELS[surface]}`,
  }));

const text = (
  group: PairingGroup,
  scope: PairingScope = 'wcag',
): Pick<ContrastPairing, 'group' | 'classification' | 'scope' | 'criterion'> => ({
  group,
  classification: 'text',
  scope,
  criterion: scope === 'wcag' ? '1.4.3' : null,
});

function statusPairings(): ContrastPairing[] {
  const pairings: ContrastPairing[] = [
    {
      id: 'status:neutral:text',
      ...text('status'),
      foreground: '--cinder-status-neutral-text',
      background: '--cinder-status-neutral-background',
      description: 'Neutral status text on its background',
    },
  ];
  for (const status of STATUSES) {
    const prefix = `--cinder-status-${status}`;
    pairings.push({
      id: `status:${status}:text`,
      ...text('status'),
      foreground: `${prefix}-text`,
      background: `${prefix}-background`,
      description: `${status} status text on its background`,
    });
    // Only a danger fill is a control's (Button), so only it has hover and pressed steps.
    const states = status === 'danger' ? ['solid', 'solid-hover', 'solid-active'] : ['solid'];
    for (const state of states) {
      pairings.push({
        id: `status:${status}:contrast:${state}`,
        ...text('status'),
        foreground: `${prefix}-contrast`,
        background: `${prefix}-${state}`,
        description: `${status} label on the ${state} fill`,
      });
    }
  }
  return pairings;
}

function decorativePairings(): ContrastPairing[] {
  const advisory = (floor: number, group: PairingGroup = 'decorative-border') => ({
    group,
    classification: 'decorative-separator' as const,
    scope: 'cinder-advisory' as const,
    criterion: null,
    advisoryFloor: floor,
  });
  // The structural tiers separate regions and outline containers; the region
  // is identified by its surface and content, so WCAG 1.4.11 does not apply
  // and their floors only keep each one perceptible. Each tier has its own
  // floor, pinned to the weight it ships at (COR-1552: 5%, 9% and 15% of the
  // ink). That the structural tiers stay BELOW the control tier is asserted
  // separately (check-token-contrast-borders.test.ts).
  const pairings: ContrastPairing[] = [
    ...onSurfaces(
      'border:muted',
      '--cinder-border-muted',
      advisory(STRUCTURAL_MUTED_BORDER),
      'Muted border',
    ),
    ...onSurfaces(
      'border:structural',
      '--cinder-border',
      advisory(STRUCTURAL_BORDER),
      'Structural border',
    ),
    ...onSurfaces(
      'border:strong',
      '--cinder-border-strong',
      advisory(STRUCTURAL_STRONG_BORDER),
      'Strong structural border',
    ),
    ...onSurfaces('border:faint', '--cinder-border-faint', advisory(FAINT_BORDER), 'Faint border'),
    {
      id: 'border:accent',
      ...advisory(DECORATIVE_BORDER, 'accent'),
      foreground: '--cinder-accent-border',
      background: '--cinder-accent-background',
      description: 'Accent border on the accent background',
    },
    {
      id: 'border:neutral-status',
      ...advisory(NEUTRAL_STATUS_BORDER, 'status'),
      foreground: '--cinder-status-neutral-border',
      background: '--cinder-status-neutral-background',
      description: 'Neutral status border on its background',
    },
  ];
  for (const status of STATUSES) {
    pairings.push({
      id: `border:${status}-status`,
      ...advisory(DECORATIVE_BORDER, 'status'),
      foreground: `--cinder-status-${status}-border`,
      background: `--cinder-status-${status}-background`,
      description: `${status} status border on its background`,
    });
  }
  return pairings;
}

/*
 * `--cinder-accent-solid-active` is deliberately not paired with the accent label: Cinder's buttons
 * paint the pressed fill with `--cinder-accent-solid-active-on-fill` instead, because the general
 * active tone drops the label below 4.5:1 in the dark arm.
 */
export const CONTRAST_PAIRINGS: readonly ContrastPairing[] = [
  ...onSurfaces('text:default', '--cinder-text-default', text('text'), 'Default text'),
  ...onSurfaces('text:muted', '--cinder-text-muted', text('text'), 'Muted text'),
  // COR-2308 lifted the subtle tier to 50% (light) and 68% (dark), close enough to the AA floor
  // that it is gated on every surface: light 5.31:1 at its lowest (on the inset), dark 5.79:1 (on
  // raised).
  ...onSurfaces('text:subtle', '--cinder-text-subtle', text('text'), 'Subtle text'),
  // The raised surface and the neutral chip fill join the others for the suggested treatment
  // (COR-2326), which draws accent text on grouped-list and inspector rows (both on
  // `--cinder-surface-raised`) and on a neutral chip (on `--cinder-status-neutral-background`).
  // Named in words, as the other pairings are: the id keeps the property, the description does not.
  ...(
    [
      ['--cinder-surface', SURFACE_LABELS['--cinder-surface']],
      ['--cinder-surface-canvas', SURFACE_LABELS['--cinder-surface-canvas']],
      ['--cinder-surface-inset', SURFACE_LABELS['--cinder-surface-inset']],
      ['--cinder-surface-raised', SURFACE_LABELS['--cinder-surface-raised']],
      ['--cinder-status-neutral-background', 'a neutral chip'],
    ] as const
  ).map(([background, label]): ContrastPairing => ({
    id: `accent:text:${background.replace('--cinder-', '')}`,
    ...text('accent'),
    foreground: '--cinder-accent-text',
    background,
    description: `Accent text on ${label}`,
  })),
  ...(
    [
      ['solid', 'solid fill'],
      ['solid-hover', 'hovered solid fill'],
      ['solid-active-on-fill', 'pressed solid fill'],
    ] as const
  ).map(([state, label]): ContrastPairing => ({
    id: `accent:contrast:${state}`,
    ...text('accent'),
    foreground: '--cinder-accent-contrast',
    background: `--cinder-accent-${state}`,
    description: `Accent label on the ${label}`,
  })),
  {
    id: 'accent:soft:text',
    ...text('accent'),
    foreground: '--cinder-accent-text',
    background: '--cinder-accent-background',
    description: 'Accent text on the soft accent background',
  },
  ...statusPairings(),
  {
    id: 'severity:critical',
    ...text('severity'),
    foreground: '--cinder-severity-critical',
    background: '--cinder-severity-critical-background',
    description: 'Critical severity text on its background',
  },
  {
    id: 'text:status-dot',
    ...text('text'),
    foreground: '--cinder-status-dot-color',
    background: '--cinder-surface-inset',
    description: 'Status dot color on the inset surface',
  },
  {
    id: 'text:toc-link',
    ...text('text'),
    foreground: '--cinder-table-of-contents-link-color',
    background: '--cinder-surface-canvas',
    description: 'Table of contents link on the canvas',
  },
  {
    id: 'text:toc-link-active',
    ...text('text'),
    foreground: '--cinder-table-of-contents-link-active-color',
    background: '--cinder-surface-hover',
    description: 'Active table of contents link on a hovered surface',
  },
  ...ANSI_COLORS.map((name): ContrastPairing => ({
    id: `terminal:ansi:${name}`,
    ...text('terminal'),
    foreground: `--cinder-terminal-ansi-${name}`,
    background: '--cinder-surface-inset',
    description: `Terminal ${name} on the inset surface`,
  })),
  ...(['--cinder-surface-canvas', '--cinder-surface'] as const).map(
    (background): ContrastPairing => ({
      id: `focus:ring:${SURFACE_LABELS[background]}`,
      group: 'focus',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
      foreground: '--cinder-ring-color',
      background,
      description: `Focus ring against ${SURFACE_LABELS[background]}`,
    }),
  ),
  // A control's resting edge (`border.control`) is quiet by owner decision and is not held to
  // 1.4.11; the tier it becomes under `prefers-contrast: more`, which also fills neutral
  // indicators, is.
  ...onSurfaces(
    'border:contrast',
    '--cinder-border-contrast',
    {
      group: 'control-border',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
    },
    'Contrast-tier border',
  ),
  ...onSurfaces(
    'border:contrast-hover',
    '--cinder-border-contrast-hover',
    {
      group: 'control-border',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
    },
    'Hovered contrast-tier border',
  ),
  // COR-2312: an off switch is its track and nothing else, so the track clears 3:1 on every
  // surface in both themes.
  ...onSurfaces(
    'toggle:track-off',
    '--cinder-toggle-track-off-resting',
    {
      group: 'control-border',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
    },
    'Off Toggle track',
  ),
  // A lone warning dot is often the only sign of the warning, so its fill clears 3:1 on every
  // surface. `status.warning.solid` does not in light (about 1.9:1); the indicator token does.
  ...onSurfaces(
    'status:warning-indicator',
    '--cinder-status-warning-indicator',
    {
      group: 'status',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
    },
    'Warning indicator dot',
  ),
  // COR-2312: a selected SegmentedControl segment is a raised pill on the inset track, about
  // 1.1:1 on its own, so its 1px contrast-tier ring is the indicator: it clears 3:1 against the
  // track it sits on and the pill it outlines.
  ...(['--cinder-surface-inset', '--cinder-surface-raised'] as const).map(
    (background): ContrastPairing => ({
      id: `segmented-control:selected-indicator:${SURFACE_LABELS[background]}`,
      group: 'control-border',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
      foreground: '--cinder-border-contrast',
      background,
      description: `Selected SegmentedControl ring against ${SURFACE_LABELS[background]}`,
    }),
  ),
  {
    id: 'chip:selected-ring',
    group: 'accent',
    classification: 'non-text-indicator',
    scope: 'wcag',
    criterion: '1.4.11',
    foreground: '--cinder-accent-solid',
    background: '--cinder-accent-background',
    description: 'Selected Chip accent ring on its accent tint',
  },
  ...Array.from({ length: CHART_SERIES_COUNT }, (_, index): ContrastPairing[] =>
    (['--cinder-surface-canvas', '--cinder-surface'] as const).map((background) => ({
      id: `chart:series-${index + 1}:${SURFACE_LABELS[background]}`,
      group: 'chart',
      classification: 'non-text-indicator',
      scope: 'wcag',
      criterion: '1.4.11',
      foreground: `--cinder-chart-series-${index + 1}`,
      background,
      description: `Chart series ${index + 1} against ${SURFACE_LABELS[background]}`,
    })),
  ).flat(),
  ...onSurfaces(
    'polarity-ink',
    '--cinder-polarity-ink',
    { ...text('polarity', 'cinder-advisory'), advisoryFloor: 4.5 },
    'Polarity ink',
  ),
  ...decorativePairings(),
  ...onSurfaces(
    'disabled:text',
    '--cinder-text-disabled',
    {
      group: 'disabled',
      classification: 'disabled',
      scope: 'wcag',
      criterion: null,
    },
    'Disabled text',
  ),
  {
    id: 'disabled:opacity',
    group: 'disabled',
    classification: 'disabled',
    scope: 'wcag',
    criterion: null,
    foreground: '--cinder-text-default',
    background: '--cinder-surface',
    opacity: '--cinder-opacity-disabled',
    description: 'Default text dimmed by the disabled opacity',
  },
];
