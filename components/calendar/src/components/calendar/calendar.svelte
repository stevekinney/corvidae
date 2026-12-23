<script lang="ts" module>
  export type { CalendarProps } from './calendar.types.ts';
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import type { CalendarProps } from './calendar.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    addDays,
    addMonths,
    clampDayToMonth,
    createCalendarDate,
    isSupportedCalendarDate,
    localTodayIso,
    parseIsoDate,
    startOfMonth,
    startOfWeek,
    toIsoDate,
  } from '@lostgradient/foundation/_internal/calendar-date.ts';
  import './calendar.css';

  type CalendarRangeValue = {
    start: string | undefined;
    end: string | undefined;
  };

  type CalendarCell = {
    iso: string;
    day: number;
    inMonth: boolean;
    disabled: boolean;
    focused: boolean;
    selected: boolean;
    rangeStart: boolean;
    rangeEnd: boolean;
    inRange: boolean;
    rangePreview: boolean;
    ariaLabel: string;
  };

  const WEEKDAY_INDEXES = [0, 1, 2, 3, 4, 5, 6] as const;
  let {
    id,
    selectionMode = 'single',
    rangeStart,
    rangeEnd,
    onRangeChange,
    rangeHover,
    value = $bindable<string | undefined>(undefined),
    month,
    min,
    max,
    firstDayOfWeek = 0,
    locale = 'en-US',
    label = 'Calendar',
    disabled = false,
    class: className,
    onValueChange,
    disabledDate,
    ...rest
  }: CalendarProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const titleId = $derived(`${rootId}-title`);
  const monthGridId = $derived(`${rootId}-grid`);

  function isISOWithinBounds(iso: string): boolean {
    if (min && iso < min) return false;
    if (max && iso > max) return false;
    return true;
  }

  function isDateDisabled(iso: string): boolean {
    if (!isISOWithinBounds(iso)) return true;
    return disabledDate?.(iso) ?? false;
  }

  function resolveAnchorIso(
    valueProp: string | undefined,
    monthProp: string | undefined,
    rangeStartProp: string | undefined,
    rangeEndProp: string | undefined,
    fallbackIso: string,
  ): string {
    const selectedValue =
      valueProp ?? (selectionMode === 'range' ? (rangeEndProp ?? rangeStartProp) : undefined);
    if (selectedValue && parseIsoDate(selectedValue)) {
      if (min && selectedValue < min) return min;
      if (max && selectedValue > max) return max;
      return selectedValue;
    }
    if (monthProp && parseIsoDate(monthProp)) return monthProp;
    if (min && parseIsoDate(min) && fallbackIso < min) return min;
    if (max && parseIsoDate(max) && fallbackIso > max) return max;
    return fallbackIso;
  }

  const initialTodayIso = localTodayIso();
  const initialAnchorIso = untrack(() =>
    resolveAnchorIso(value, month, rangeStart, rangeEnd, initialTodayIso),
  );
  const initialFocusedIso = untrack(() => initialAnchorIso);
  let todayIso = $state(localTodayIso());

  // Keeps `todayIso` live across a midnight rollover in a long-lived session —
  // both while the tab stays open (interval) and, far more commonly, while it
  // sits backgrounded overnight (visibilitychange). Never runs during SSR, so
  // `document`/`setInterval` are safe to reference unguarded here.
  $effect(() => {
    const refresh = () => (todayIso = localTodayIso());
    const timer = setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  });

  // `todayIso` is read untracked here: it only ever matters to this anchor as a
  // *fallback* for an uncontrolled calendar (no `value`/`month`). Tracking it
  // would make the sync effect below re-anchor on every midnight/visibility
  // refresh, snapping an already-navigated, uncontrolled view back to today's
  // month. `todayIso` still drives the `aria-current="date"` marker directly
  // in the template, which is the only thing a live refresh should move.
  const anchorIso = $derived(
    resolveAnchorIso(
      value,
      month,
      rangeStart,
      rangeEnd,
      untrack(() => todayIso),
    ),
  );
  const anchorDate = $derived(parseIsoDate(anchorIso) ?? parseIsoDate(todayIso)!);
  let visibleMonthDate = $state(
    startOfMonth(parseIsoDate(initialAnchorIso) ?? parseIsoDate(initialTodayIso)!),
  );
  let focusedIso = $state(initialFocusedIso);
  let hoverIso = $state<string | undefined>(undefined);
  let uncontrolledRange = $state<CalendarRangeValue>({
    start: undefined,
    end: undefined,
  });
  let wasRangeControlled = $state(false);
  let lastSyncedAnchorIso = $state<string | null>(initialAnchorIso);
  const focusedDayId = $derived(`${monthGridId}-day-${focusedIso}`);
  const selectedRangeStart = $derived(rangeStart ?? uncontrolledRange.start);
  const selectedRangeEnd = $derived(rangeEnd ?? uncontrolledRange.end);

  // Keep the internal range mirror in step with controlled callers, including
  // the transition from an endpoint to `undefined`. Without the remembered
  // controlled mode, clearing both props would reveal the last clicked range.
  $effect(() => {
    if (!wasRangeControlled && rangeStart === undefined && rangeEnd === undefined) return;
    uncontrolledRange = { start: rangeStart, end: rangeEnd };
    wasRangeControlled = true;
  });

  $effect(() => {
    if (anchorIso === lastSyncedAnchorIso) return;
    visibleMonthDate = startOfMonth(anchorDate);
    focusedIso = anchorIso;
    lastSyncedAnchorIso = anchorIso;
  });

  const monthLabel = $derived(
    new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
      era: visibleMonthDate.getUTCFullYear() <= 0 ? 'short' : undefined,
      timeZone: 'UTC',
    }).format(visibleMonthDate),
  );

  const weekdayLabels = $derived(
    WEEKDAY_INDEXES.map((index) => {
      const dayIndex = (index + firstDayOfWeek) % 7;
      const base = createCalendarDate(2024, 0, 7 + dayIndex);
      return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(base);
    }),
  );

  const cells = $derived.by(() => {
    const first = startOfMonth(visibleMonthDate);
    const gridStart = startOfWeek(first, firstDayOfWeek);
    const selectedIso = value;
    const start =
      selectedRangeStart && parseIsoDate(selectedRangeStart) ? selectedRangeStart : undefined;
    const end = selectedRangeEnd && parseIsoDate(selectedRangeEnd) ? selectedRangeEnd : undefined;
    const preview = hoverIso ?? rangeHover;
    const previewEnd = preview && parseIsoDate(preview) ? preview : undefined;
    const rangeLow =
      start && (end ?? previewEnd)
        ? start < (end ?? previewEnd!)
          ? start
          : (end ?? previewEnd!)
        : undefined;
    const rangeHigh =
      start && (end ?? previewEnd)
        ? start > (end ?? previewEnd!)
          ? start
          : (end ?? previewEnd!)
        : undefined;
    const focused = focusedIso;
    const dayLabelFmt = new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    });
    const dayLabelWithEraFmt = new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      era: 'short',
      timeZone: 'UTC',
    });
    const next: CalendarCell[] = [];
    for (let index = 0; index < 42; index += 1) {
      const date = addDays(gridStart, index);
      const supported = isSupportedCalendarDate(date);
      const iso = supported ? toIsoDate(date) : '';
      next.push({
        iso,
        day: date.getUTCDate(),
        inMonth: date.getUTCMonth() === visibleMonthDate.getUTCMonth(),
        disabled: disabled || !supported || isDateDisabled(iso),
        focused: iso === focused,
        selected: iso === selectedIso,
        rangeStart: selectionMode === 'range' && iso === start,
        rangeEnd: selectionMode === 'range' && iso === end,
        inRange:
          selectionMode === 'range' &&
          !!end &&
          !!rangeLow &&
          !!rangeHigh &&
          iso > rangeLow &&
          iso < rangeHigh,
        rangePreview:
          selectionMode === 'range' &&
          !end &&
          !!previewEnd &&
          !!rangeLow &&
          !!rangeHigh &&
          iso !== start &&
          iso >= rangeLow &&
          iso <= rangeHigh,
        ariaLabel:
          date.getUTCFullYear() <= 0 ? dayLabelWithEraFmt.format(date) : dayLabelFmt.format(date),
      });
    }
    return next;
  });

  const rows = $derived.by(() => {
    const next: CalendarCell[][] = [];
    for (let index = 0; index < cells.length; index += 7) {
      next.push(cells.slice(index, index + 7));
    }
    return next;
  });

  async function focusDate(iso: string, moveDomFocus = false) {
    const parsed = parseIsoDate(iso);
    if (!parsed) return;
    if (min && iso < min) iso = min;
    if (max && iso > max) iso = max;
    const clamped = parseIsoDate(iso);
    if (!clamped) return;
    focusedIso = iso;
    visibleMonthDate = startOfMonth(clamped);
    if (!moveDomFocus) return;
    await tick();
    const target = document.getElementById(focusedDayId) as HTMLButtonElement | null;
    target?.focus();
  }

  function commitDate(iso: string) {
    if (disabled || !parseIsoDate(iso) || isDateDisabled(iso)) return;
    if (selectionMode === 'range') {
      const start = selectedRangeStart;
      const end = selectedRangeEnd;
      const next =
        !start || end
          ? { start: iso, end: undefined }
          : iso < start
            ? { start: iso, end: start }
            : { start, end: iso };
      if (next.end && rangeContainsDisabledDate(next.start, next.end)) return;
      uncontrolledRange = next;
      onRangeChange?.(next);
      value = next.end ?? next.start;
      focusedIso = iso;
      return;
    }
    value = iso;
    focusedIso = iso;
    onValueChange?.(iso);
  }

  function rangeContainsDisabledDate(start: string, end: string): boolean {
    if (!disabledDate) return false;
    const first = parseIsoDate(start);
    const last = parseIsoDate(end);
    if (!first || !last) return true;
    for (let date = addDays(first, 1); toIsoDate(date) < end; date = addDays(date, 1)) {
      if (isDateDisabled(toIsoDate(date))) return true;
    }
    return false;
  }

  async function moveFocusedByDays(delta: number) {
    const base = parseIsoDate(focusedIso) ?? visibleMonthDate;
    const next = addDays(base, delta);
    await focusDate(toIsoDate(next), true);
  }

  async function moveFocusedByMonths(delta: number, moveDomFocus = true) {
    const base = parseIsoDate(focusedIso) ?? visibleMonthDate;
    const monthStart = addMonths(startOfMonth(base), delta);
    const candidate = clampDayToMonth(
      monthStart.getUTCFullYear(),
      monthStart.getUTCMonth(),
      base.getUTCDate(),
    );
    await focusDate(toIsoDate(candidate), moveDomFocus);
  }

  async function handleKeydown(event: KeyboardEvent) {
    if (disabled) return;

    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        await moveFocusedByDays(-1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        await moveFocusedByDays(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        await moveFocusedByDays(-7);
        break;
      case 'ArrowDown':
        event.preventDefault();
        await moveFocusedByDays(7);
        break;
      case 'Home': {
        event.preventDefault();
        const focused = parseIsoDate(focusedIso) ?? visibleMonthDate;
        const weekStart = startOfWeek(focused, firstDayOfWeek);
        await focusDate(toIsoDate(weekStart), true);
        break;
      }
      case 'End': {
        event.preventDefault();
        const focused = parseIsoDate(focusedIso) ?? visibleMonthDate;
        const weekEnd = addDays(startOfWeek(focused, firstDayOfWeek), 6);
        await focusDate(toIsoDate(weekEnd), true);
        break;
      }
      case 'PageUp':
        event.preventDefault();
        await moveFocusedByMonths(-1);
        break;
      case 'PageDown':
        event.preventDefault();
        await moveFocusedByMonths(1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        commitDate(focusedIso);
        break;
      default:
        break;
    }
  }

  function canGoPrevMonth(): boolean {
    const prev = addMonths(visibleMonthDate, -1);
    if (!isSupportedCalendarDate(prev)) return false;
    if (!min) return true;
    const monthEnd = createCalendarDate(prev.getUTCFullYear(), prev.getUTCMonth() + 1, 0);
    return toIsoDate(monthEnd) >= min;
  }

  function canGoNextMonth(): boolean {
    const next = addMonths(visibleMonthDate, 1);
    if (!isSupportedCalendarDate(next)) return false;
    if (!max) return true;
    const monthStart = createCalendarDate(next.getUTCFullYear(), next.getUTCMonth(), 1);
    return toIsoDate(monthStart) <= max;
  }
</script>

<div {...rest} aria-label={label} class={classNames('cinder-calendar', className)}>
  <div class="cinder-calendar__header">
    <button
      type="button"
      class="cinder-calendar__nav"
      aria-label="Previous month"
      onclick={() => {
        void moveFocusedByMonths(-1, false);
      }}
      disabled={disabled || !canGoPrevMonth()}
    >
      <ChevronLeft aria-hidden="true" />
    </button>
    <p id={titleId} class="cinder-calendar__title">{monthLabel}</p>
    <button
      type="button"
      class="cinder-calendar__nav"
      aria-label="Next month"
      onclick={() => {
        void moveFocusedByMonths(1, false);
      }}
      disabled={disabled || !canGoNextMonth()}
    >
      <ChevronRight aria-hidden="true" />
    </button>
  </div>

  <div class="cinder-calendar__weekdays" aria-hidden="true">
    {#each weekdayLabels as weekday (weekday)}
      <span class="cinder-calendar__weekday">{weekday}</span>
    {/each}
  </div>

  <div
    id={monthGridId}
    class="cinder-calendar__grid"
    role="grid"
    aria-labelledby={titleId}
    aria-multiselectable={selectionMode === 'range' ? 'true' : undefined}
    tabindex="-1"
    onkeydown={handleKeydown}
    onmouseleave={() => {
      hoverIso = undefined;
    }}
  >
    {#each rows as row, rowIndex (row[0]?.iso || rowIndex)}
      <div role="row" class="cinder-calendar__grid-row">
        {#each row as cell, cellIndex (cell.iso || cellIndex)}
          <div
            role="gridcell"
            aria-selected={cell.selected ||
              cell.rangeStart ||
              cell.rangeEnd ||
              cell.inRange ||
              undefined}
            class="cinder-calendar__gridcell"
          >
            <button
              type="button"
              id={cell.iso ? `${monthGridId}-day-${cell.iso}` : undefined}
              class="cinder-calendar__day"
              data-outside={cell.inMonth ? undefined : ''}
              data-selected={cell.selected ? '' : undefined}
              data-range-start={cell.rangeStart ? '' : undefined}
              data-range-end={cell.rangeEnd ? '' : undefined}
              data-in-range={cell.inRange ? '' : undefined}
              data-range-preview={cell.rangePreview ? '' : undefined}
              data-focused={cell.focused ? '' : undefined}
              aria-current={cell.iso === todayIso ? 'date' : undefined}
              aria-label={cell.ariaLabel}
              aria-disabled={cell.disabled ? 'true' : undefined}
              tabindex={cell.focused ? 0 : -1}
              onclick={() => {
                commitDate(cell.iso);
              }}
              onfocus={() => {
                if (cell.iso) focusedIso = cell.iso;
              }}
              onmouseenter={() => {
                if (selectionMode === 'range' && selectedRangeStart && !selectedRangeEnd) {
                  hoverIso = cell.iso;
                }
              }}
              onmouseleave={() => {
                hoverIso = undefined;
              }}
            >
              {cell.day}
            </button>
          </div>
        {/each}
      </div>
    {/each}
  </div>
</div>
