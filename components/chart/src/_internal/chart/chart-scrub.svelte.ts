/**
 * The state of `scrub` mode: one slider over every x value a reader can reach, reading each visible
 * series there. `LineChart` and `AreaChart` share it; it knows nothing about how a series is drawn.
 */
import type {
  ChartAxisConfiguration,
  ChartCartesianSeries,
  ChartScrubReadout,
  ChartXValue,
} from '../../components/chart.types.ts';
import { isInsidePlot } from './chart-axis-range.ts';
import {
  formatNumericValue,
  formatXValue,
  type CartesianChartModel,
  type ChartXPosition,
} from './chart-model-utilities.ts';
import { normalizeAgainstKind } from './chart-x-value.ts';

/** How many x values Page Up and Page Down move. */
const PAGE_STEP = 10;

export type ChartScrubSource = {
  model: CartesianChartModel;
  series: ChartCartesianSeries[];
  hiddenSeriesIds: string[];
  xAxis: ChartAxisConfiguration | undefined;
  yAxis: ChartAxisConfiguration | undefined;
  selectedX: ChartXValue | undefined;
  /** Stores the value the reader selected and tells the caller. */
  select: (value: ChartXValue) => void;
};

export class ChartScrub {
  readonly #source: () => ChartScrubSource;

  /** The x key the pointer or the keyboard is on, until it leaves. */
  #cursorKey = $state<string>();
  /** Whether the keyboard (or focus) is reading the plot, so the current value shows. */
  #reading = $state(false);

  constructor(source: () => ChartScrubSource) {
    this.#source = source;
  }

  get positions(): ChartXPosition[] {
    return this.#source().model.xPositions;
  }

  /** The key `selectedX` names, whether or not it is reachable. */
  selectedKey = $derived.by(() => {
    const { selectedX, model } = this.#source();
    return selectedX === undefined ? undefined : normalizeAgainstKind(selectedX, model.xKind).key;
  });

  /** A `selectedX` the data does not hold counts as unset, and is worth a warning. */
  selectionWarning = $derived.by(() => {
    const { selectedX, model } = this.#source();
    if (this.selectedKey === undefined || model.xKeys.has(this.selectedKey)) return undefined;
    return `selectedX "${String(selectedX)}" is not in the data, so nothing is selected.`;
  });

  #indexOf(key: string | undefined): number {
    return key === undefined ? -1 : this.positions.findIndex((entry) => entry.value.key === key);
  }

  /** The slider's value: the cursor, else the selection, else the first x. */
  index = $derived.by(() => {
    const cursor = this.#indexOf(this.#cursorKey);
    if (cursor >= 0) return cursor;
    return Math.max(0, this.#indexOf(this.selectedKey));
  });

  /** What is being read now, which the tooltip shows. */
  #readIndex = $derived.by(() => {
    if (this.#indexOf(this.#cursorKey) >= 0) return this.index;
    return this.#reading && this.positions.length > 0 ? this.index : -1;
  });

  /** Where the crosshair is: what is being read, else the selection, else nowhere. */
  crosshair = $derived.by(() => {
    const index = this.#readIndex >= 0 ? this.#readIndex : this.#indexOf(this.selectedKey);
    return this.positions[index];
  });

  /** Where the selection stands while the crosshair is reading somewhere else. */
  selectionMarker = $derived.by(() => {
    const selected = this.positions[this.#indexOf(this.selectedKey)];
    return selected && selected.value.key !== this.crosshair?.value.key ? selected : undefined;
  });

  #readoutAt(position: ChartXPosition): ChartScrubReadout {
    const { model, series, hiddenSeriesIds, xAxis, yAxis } = this.#source();
    const entries = model.normalizedSeries
      .filter((item) => !hiddenSeriesIds.includes(item.id))
      .map((item) => {
        const point = model.seriesPoints.get(item.id)?.get(position.value.key);
        const valueText =
          !point || point.y === null
            ? 'No value'
            : formatNumericValue(
                point.y,
                yAxis,
                series.find((entry) => entry.id === item.id)?.valueFormatter,
                { seriesId: item.id, seriesLabel: item.label, index: point.index },
              );
        return { seriesId: item.id, label: item.label, valueText, color: item.color };
      });
    return { xLabel: formatXValue(position.value, xAxis, { index: position.index }), entries };
  }

  /** The tooltip's content and where it anchors, while something is being read. */
  readout = $derived.by(() => {
    const position = this.positions[this.#readIndex];
    return position ? { ...this.#readoutAt(position), x: position.x } : undefined;
  });

  valueText = $derived.by(() => {
    const position = this.positions[this.index];
    if (!position) return undefined;
    const { xLabel, entries } = this.#readoutAt(position);
    const values = entries.map((entry) => `${entry.label} ${entry.valueText}`).join(', ');
    return `${xLabel}: ${values}`;
  });

  /** A dot on each series that has a value on the plot at the crosshair. */
  dots = $derived.by(() => {
    const position = this.crosshair;
    if (!position) return [];
    const { model, hiddenSeriesIds } = this.#source();
    return model.normalizedSeries.flatMap((item) => {
      if (hiddenSeriesIds.includes(item.id)) return [];
      const point = model.seriesPoints.get(item.id)?.get(position.value.key);
      if (!point || point.y === null) return [];
      const at = { x: point.pixelX, y: point.pixelY };
      return isInsidePlot(at, model.geometry) ? [{ ...at, id: item.id, color: item.color }] : [];
    });
  });

  focus(): void {
    this.#reading = true;
  }

  /** Blur and pointer leave put the crosshair back on the selection. */
  leave(): void {
    this.#cursorKey = undefined;
    this.#reading = false;
  }

  /**
   * Drops what no longer applies, as `clearStaleTargets` does for point targets. A slider that is
   * not drawn gets no pointer leave or blur, and an x the data lost must not return under a
   * pointer that has moved on.
   */
  settle(drawn: boolean): void {
    if (!drawn) this.leave();
    else if (this.#cursorKey !== undefined && this.#indexOf(this.#cursorKey) < 0) {
      this.#cursorKey = undefined;
    }
  }

  /** A selection set from outside moves the crosshair to it. */
  followSelection(): void {
    this.#cursorKey = undefined;
  }

  moveToPixel(pixelX: number): void {
    let nearest: ChartXPosition | undefined;
    // Positions ascend in x, so the distance falls and then rises.
    let low = 0;
    let high = this.positions.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.positions[middle]!.x < pixelX) low = middle + 1;
      else high = middle;
    }
    nearest = this.positions[low];
    const before = this.positions[low - 1];
    if (nearest && before && pixelX - before.x < nearest.x - pixelX) nearest = before;
    this.#cursorKey = nearest?.value.key;
  }

  /** Selects the current x. Moving never selects: a caller may load data on selection. */
  select(): void {
    const position = this.positions[this.index];
    if (position && position.value.key !== this.selectedKey) {
      this.#source().select(position.value.raw);
    }
  }

  keydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const last = this.positions.length - 1;
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: PAGE_STEP,
      PageDown: -PAGE_STEP,
    };
    let next: number;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else if (Object.hasOwn(steps, event.key)) next = this.index + steps[event.key]!;
    else {
      if (event.key === 'Enter') this.select();
      else if (event.key === 'Escape') this.leave();
      else return;
      event.preventDefault();
      return;
    }
    event.preventDefault();
    this.#cursorKey = this.positions[Math.min(last, Math.max(0, next))]?.value.key;
    this.#reading = true;
  }
}
