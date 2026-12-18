/** Pure geometry for the radar chart. No DOM access, so every function is unit-testable. */

/** Gap in pixels between the outer ring and the axis labels. */
const RADAR_LABEL_GAP = 10;
/** Line height in pixels used to stack wrapped axis labels. */
const RADAR_LABEL_LINE_HEIGHT = 15;
/** Smallest plot radius, so the plot stays legible in very narrow containers. */
export const RADAR_MINIMUM_RADIUS = 24;
/**
 * Smallest plot radius, in pixels, that keeps all of its ring values. A smaller plot keeps only the
 * outer value, since four numbers on a plot that size crowd each other and the series.
 */
export const RADAR_RING_LABEL_MINIMUM_RADIUS = 80;
/** Estimated glyph width as a fraction of the font size, used where text cannot be measured. */
const ESTIMATED_GLYPH_WIDTH = 0.56;
const LABEL_FONT_SIZE = 13;
/** Longest an axis label may be, as a fraction of the container width, before it wraps. */
const MAXIMUM_LABEL_WIDTH_FRACTION = 0.3;
const MINIMUM_LABEL_WIDTH = 24;
const NICE_STEPS = [1, 2, 2.5, 5, 10] as const;

export type RadarLabelAnchor = 'start' | 'middle' | 'end';

type RadarAxisLabelLayout = {
  /** One to two lines; the last line is truncated with an ellipsis when it cannot fit. */
  lines: string[];
  x: number;
  /** Baseline of the first line. */
  y: number;
  anchor: RadarLabelAnchor;
  lineHeight: number;
};

export type RadarLayout = {
  centerX: number;
  centerY: number;
  radius: number;
  /** The height the plot and its labels need: the requested height, or less when width limits the plot. */
  height: number;
  labels: RadarAxisLabelLayout[];
};

/**
 * Rounds a positive value up to the next of 1, 2, 2.5, 5 or 10 times a power of ten. Zero,
 * negative and non-finite values fall back to `1`.
 */
export function niceMaximum(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const magnitude = 10 ** exponent;
  const mantissa = value / magnitude;
  const step = NICE_STEPS.find((candidate) => mantissa <= candidate + 1e-9) ?? 10;
  return Number((step * magnitude).toPrecision(12));
}

/** The angle of an axis in radians. Axis 0 sits at 12 o'clock and axes run clockwise. */
function axisAngle(index: number, count: number): number {
  return -Math.PI / 2 + (2 * Math.PI * index) / count;
}

/** The point on an axis at `fraction` of `radius` from the centre. */
export function vertexPoint(
  index: number,
  count: number,
  radius: number,
  fraction: number,
  centerX = 0,
  centerY = 0,
): { x: number; y: number } {
  const angle = axisAngle(index, count);
  return {
    x: centerX + Math.cos(angle) * radius * fraction,
    y: centerY + Math.sin(angle) * radius * fraction,
  };
}

/** Formats points as an SVG `points` attribute value, rounded so output stays compact. */
export function polygonPoints(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((point) => `${round(point.x)},${round(point.y)}`).join(' ');
}

/** Picks the `text-anchor` for a label at `angle`: middle within about ten degrees of vertical. */
export function labelAnchor(angle: number): RadarLabelAnchor {
  const horizontal = Math.cos(angle);
  if (horizontal > 0.17) return 'start';
  if (horizontal < -0.17) return 'end';
  return 'middle';
}

/** Estimates the rendered width of `text` in pixels. */
function estimateTextWidth(text: string): number {
  return text.length * LABEL_FONT_SIZE * ESTIMATED_GLYPH_WIDTH;
}

function truncate(text: string, maximumCharacters: number): string {
  if (text.length <= maximumCharacters) return text;
  return `${text.slice(0, Math.max(1, maximumCharacters - 1)).trimEnd()}…`;
}

/**
 * Wraps `text` onto at most two lines of `maximumWidth` pixels, breaking on spaces and
 * truncating with an ellipsis as the last resort.
 */
export function wrapLabel(text: string, maximumWidth: number): string[] {
  const maximumCharacters = Math.max(
    2,
    Math.floor(maximumWidth / (LABEL_FONT_SIZE * ESTIMATED_GLYPH_WIDTH)),
  );
  if (text.length <= maximumCharacters) return [text];
  const words = text.split(/\s+/).filter(Boolean);
  let first = '';
  let index = 0;
  while (index < words.length) {
    const candidate = first ? `${first} ${words[index]}` : (words[index] ?? '');
    if (candidate.length > maximumCharacters) break;
    first = candidate;
    index += 1;
  }
  if (!first) return [truncate(text, maximumCharacters)];
  const rest = words.slice(index).join(' ');
  return rest ? [first, truncate(rest, maximumCharacters)] : [first];
}

/**
 * Lays out the plot and its axis labels inside `width` by `height`. The radius is derived from
 * the label extents so labels never leave the container, down to a floor of
 * {@link RADAR_MINIMUM_RADIUS}.
 */
export function layoutRadar(options: {
  width: number;
  height: number;
  axisLabels: readonly string[];
}): RadarLayout {
  const { width, height: availableHeight, axisLabels } = options;
  const count = axisLabels.length;
  const centerX = width / 2;
  const maximumLabelWidth = Math.max(MINIMUM_LABEL_WIDTH, width * MAXIMUM_LABEL_WIDTH_FRACTION);
  const wrapped = axisLabels.map((text) => wrapLabel(text, maximumLabelWidth));

  // A side label starts at its spoke's tip, `cos(angle)` of the way out, so it only needs the room
  // left of that point: a spoke leaning toward the vertical leaves more width for a longer radius.
  // Each label bounds the radius on its own instead of every label sharing the widest one's room.
  let widthLimitedRadius = Number.POSITIVE_INFINITY;
  let verticalExtent = RADAR_LABEL_LINE_HEIGHT / 2;
  wrapped.forEach((lines, index) => {
    const angle = axisAngle(index, count);
    const widest = Math.max(...lines.map(estimateTextWidth));
    if (labelAnchor(angle) !== 'middle') {
      widthLimitedRadius = Math.min(
        widthLimitedRadius,
        (width / 2 - widest) / Math.abs(Math.cos(angle)) - RADAR_LABEL_GAP,
      );
    }
    if (Math.abs(Math.sin(angle)) > 0.5) {
      verticalExtent = Math.max(verticalExtent, lines.length * RADAR_LABEL_LINE_HEIGHT);
    }
  });

  const radius = Math.max(
    RADAR_MINIMUM_RADIUS,
    Math.min(
      Number.isFinite(widthLimitedRadius) ? widthLimitedRadius : width / 2 - RADAR_LABEL_GAP,
      availableHeight / 2 - verticalExtent - RADAR_LABEL_GAP,
    ),
  );
  // In a narrow container the width, not the height, limits the plot. Keep only the height the
  // plot and its labels need, so a card does not hold a small radar above a blank block.
  const height = Math.min(
    availableHeight,
    Math.ceil(2 * (radius + verticalExtent + RADAR_LABEL_GAP)),
  );
  const centerY = height / 2;

  const labels = wrapped.map((lines, index): RadarAxisLabelLayout => {
    const angle = axisAngle(index, count);
    const point = vertexPoint(index, count, radius + RADAR_LABEL_GAP, 1, centerX, centerY);
    const sine = Math.sin(angle);
    const blockOffset = (lines.length - 1) * RADAR_LABEL_LINE_HEIGHT;
    let y: number;
    if (sine < -0.5) y = point.y - blockOffset - 2;
    else if (sine > 0.5) y = point.y + RADAR_LABEL_LINE_HEIGHT * 0.8;
    else y = point.y + 4 - blockOffset / 2;
    return {
      lines,
      x: point.x,
      y,
      anchor: labelAnchor(angle),
      lineHeight: RADAR_LABEL_LINE_HEIGHT,
    };
  });

  return { centerX, centerY, radius, height, labels };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
