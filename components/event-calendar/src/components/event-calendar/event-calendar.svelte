<script lang="ts" module>
  export type {
    EventCalendarEvent,
    EventCalendarProps,
    EventCalendarToolbar,
    EventCalendarTone,
  } from './event-calendar.types.ts';
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { EventCalendarProps, EventCalendarTone } from './event-calendar.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    addDays,
    addMonths,
    clampDayToMonth,
    createCalendarDate,
    isSupportedCalendarDate,
    parseIsoDate,
    startOfMonth,
    startOfWeek,
    toIsoDate,
  } from '@lostgradient/foundation/_internal/calendar-date.ts';
  import { isKnownTimeZone, todayIsoIn } from '@lostgradient/foundation/_internal/zoned-time.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import VisuallyHiddenLiveRegion from '@lostgradient/foundation/components/_visually-hidden-live-region.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Popover from '@lostgradient/popover/components/popover/popover.svelte';
  import { ChevronLeft, ChevronRight } from '@lostgradient/foundation/components/icons/index.ts';
  import EventCalendarDayColumns from './event-calendar-day-columns.svelte';
  import {
    describeEventCount,
    placeEvents,
    type EventCalendarDayEntry,
  } from './event-calendar-days.ts';
  import './event-calendar.css';

  type EventCalendarCell = {
    iso: string;
    day: number;
    inMonth: boolean;
    entries: EventCalendarDayEntry[];
    ariaLabel: string;
  };

  const WEEKDAY_INDEXES = [0, 1, 2, 3, 4, 5, 6] as const;
  const TONE_SHAPES: Record<EventCalendarTone, string> = {
    accent: 'circle',
    neutral: 'ring',
    success: 'square',
    warning: 'triangle',
    danger: 'diamond',
  };

  let {
    id,
    month = $bindable<string | undefined>(undefined),
    today,
    timeZone,
    startDate = $bindable<string | undefined>(undefined),
    dayCount = 7,
    events,
    firstDayOfWeek = 0,
    locale = 'en-US',
    maxEventsPerDay = 3,
    label = 'Event calendar',
    headingLevel = 2,
    layout = 'auto',
    onEventSelect,
    onDaySelect,
    onMonthChange,
    onStartDateChange,
    emptyDaysVisible = true,
    toolbarVisible = true,
    toolbar,
    dayLabel,
    timeLabel,
    todayLabel = 'Today',
    previousMonthLabel = 'Previous month',
    nextMonthLabel = 'Next month',
    previousDaysLabel = 'Previous days',
    nextDaysLabel = 'Next days',
    allDayLabel = 'All day',
    moreLabel = (count: number) => `+${count} more`,
    emptyLabel,
    class: className,
    ...rest
  }: EventCalendarProps = $props();

  const generatedId = $props.id();
  const rootId = $derived(id ?? generatedId);
  const titleId = $derived(`${rootId}-title`);
  const gridId = $derived(`${rootId}-grid`);
  const agendaId = $derived(`${rootId}-agenda`);
  const moreTitleId = $derived(`${rootId}-more-title`);

  const titleLevel = $derived(headingLevel === 3 || headingLevel === 4 ? headingLevel : 2);
  const titleTag = $derived(`h${titleLevel}`);
  const subTag = $derived(`h${titleLevel + 1}`);
  const visibleEventLimit = $derived(
    Number.isFinite(maxEventsPerDay) ? Math.max(1, Math.floor(maxEventsPerDay)) : 3,
  );
  const weekStart = $derived(
    Number.isInteger(firstDayOfWeek) && firstDayOfWeek >= 0 && firstDayOfWeek <= 6
      ? firstDayOfWeek
      : 0,
  );
  const showGrid = $derived(layout !== 'agenda');
  const showAgenda = $derived(layout !== 'grid');

  function parseMonth(value: string | undefined): Date | null {
    if (!value) return null;
    const match = /^(\d{4})-(\d{2})$/.exec(value);
    if (!match) return null;
    const monthValue = Number(match[2]);
    if (monthValue < 1 || monthValue > 12) return null;
    return createCalendarDate(Number(match[1]), monthValue - 1, 1);
  }

  function monthKey(date: Date): string {
    return toIsoDate(date).slice(0, 7);
  }

  const zone = $derived.by(() => {
    if (timeZone === undefined || isKnownTimeZone(timeZone)) return timeZone;
    devWarn(`[cinder/EventCalendar] unknown timeZone "${timeZone}"; using the browser's zone.`);
    return undefined;
  });

  let liveToday = $state(untrack(() => todayIsoIn(zone)));

  // Keeps today live across a midnight rollover while the tab stays open (interval) or sits
  // backgrounded overnight (visibilitychange). Never runs during SSR. A caller-supplied `today`
  // wins, so tests and previews stay deterministic.
  $effect(() => {
    const refresh = () => (liveToday = todayIsoIn(zone));
    refresh();
    const timer = setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  });

  const todayIso = $derived(today && parseIsoDate(today) ? today : liveToday);

  function defaultFocusFor(monthDate: Date, todayValue: string): string {
    const todayDate = parseIsoDate(todayValue);
    return todayDate && monthKey(todayDate) === monthKey(monthDate)
      ? todayValue
      : toIsoDate(monthDate);
  }

  const initialToday = untrack(() => todayIso);
  const initialMonth = untrack(
    () => parseMonth(month) ?? startOfMonth(parseIsoDate(initialToday) ?? new Date(0)),
  );
  let visibleMonth = $state(initialMonth);
  let focusedIso = $state(defaultFocusFor(initialMonth, initialToday));
  // The day whose event controls are currently reachable by Tab and the arrow keys.
  let actionableIso = $state<string | undefined>(undefined);
  // The day the reader last chose, drawn with a ring and a tint so a click leaves a visible mark.
  let selectedIso = $state<string | undefined>(undefined);
  let overflowIso = $state<string | undefined>(undefined);
  let overflowOpen = $state(false);
  let overflowAnchor = $state<HTMLElement | null>(null);
  let announcement = $state('');
  let lastAnnouncedMonth = untrack(() => monthKey(visibleMonth));

  const visibleKey = $derived(monthKey(visibleMonth));

  // A controlled `month` change moves the view; an invalid or missing value leaves it alone.
  $effect(() => {
    const parsed = parseMonth(month);
    if (!parsed) return;
    untrack(() => {
      if (monthKey(parsed) === visibleKey) return;
      visibleMonth = parsed;
      focusedIso = defaultFocusFor(parsed, todayIso);
      actionableIso = undefined;
      overflowOpen = false;
    });
  });

  function showMonth(target: Date, nextFocus: string) {
    if (!isSupportedCalendarDate(target)) return;
    focusedIso = nextFocus;
    const key = monthKey(target);
    if (key === visibleKey) return;
    visibleMonth = target;
    actionableIso = undefined;
    overflowOpen = false;
    month = key;
    onMonthChange?.(key);
  }

  const monthLabel = $derived(
    new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
      era: visibleMonth.getUTCFullYear() <= 0 ? 'short' : undefined,
      timeZone: 'UTC',
    }).format(visibleMonth),
  );

  const weekdays = $derived(
    WEEKDAY_INDEXES.map((index) => {
      const base = createCalendarDate(2024, 0, 7 + ((index + weekStart) % 7));
      return {
        index,
        short: new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(base),
        long: new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(base),
      };
    }),
  );

  const gridStart = $derived(startOfWeek(startOfMonth(visibleMonth), weekStart));
  const rangeStartIso = $derived(toIsoDate(gridStart));
  const rangeEndIso = $derived(toIsoDate(addDays(gridStart, 41)));

  const eventsByDay = $derived.by(() => {
    const format = new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: zone,
    });
    return placeEvents(
      events,
      rangeStartIso,
      rangeEndIso,
      (instant) => format.format(instant),
      zone,
    );
  });

  const cells = $derived.by(() => {
    const longFormat = new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    });
    const longEraFormat = new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      era: 'short',
      timeZone: 'UTC',
    });
    const next: EventCalendarCell[] = [];
    for (let index = 0; index < 42; index += 1) {
      const date = addDays(gridStart, index);
      const supported = isSupportedCalendarDate(date);
      const iso = supported ? toIsoDate(date) : '';
      const entries = iso ? (eventsByDay.get(iso) ?? []) : [];
      const dayName = (date.getUTCFullYear() <= 0 ? longEraFormat : longFormat).format(date);
      next.push({
        iso,
        day: date.getUTCDate(),
        inMonth: date.getUTCMonth() === visibleMonth.getUTCMonth(),
        entries,
        ariaLabel: `${dayName}${iso === todayIso ? ', today' : ''}, ${describeEventCount(entries.length)}`,
      });
    }
    return next;
  });

  const rows = $derived.by(() => {
    const next: EventCalendarCell[][] = [];
    for (let index = 0; index < cells.length; index += 7) next.push(cells.slice(index, index + 7));
    return next;
  });

  const agendaDays = $derived(cells.filter((cell) => cell.inMonth && cell.entries.length > 0));
  const monthEventCount = $derived(
    cells.reduce((total, cell) => total + (cell.inMonth ? cell.entries.length : 0), 0),
  );

  const agendaFormat = $derived(
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  );
  const overflowFormat = $derived(
    new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  );

  // Announce the new month, never the first render. The count is read here so the effect also
  // re-runs when events change, but only a change of month speaks.
  $effect(() => {
    if (layout === 'days') return;
    const key = visibleKey;
    const text = `${monthLabel}, ${describeEventCount(monthEventCount)}`;
    if (key === lastAnnouncedMonth) return;
    lastAnnouncedMonth = key;
    announcement = text;
  });

  const overflowCell = $derived(cells.find((cell) => cell.iso === overflowIso));

  function dayButtonId(iso: string): string {
    return `${gridId}-day-${iso}`;
  }

  function toneOf(tone: EventCalendarTone | undefined): EventCalendarTone {
    return tone !== undefined && Object.hasOwn(TONE_SHAPES, tone) ? tone : 'neutral';
  }

  async function moveTo(iso: string) {
    const date = parseIsoDate(iso);
    if (!date || !isSupportedCalendarDate(date)) return;
    showMonth(startOfMonth(date), iso);
    await tick();
    document.getElementById(dayButtonId(iso))?.focus();
  }

  async function moveByDays(delta: number) {
    const base = parseIsoDate(focusedIso) ?? visibleMonth;
    await moveTo(toIsoDate(addDays(base, delta)));
  }

  async function moveByMonths(delta: number) {
    const base = parseIsoDate(focusedIso) ?? visibleMonth;
    const monthStart = addMonths(startOfMonth(base), delta);
    const candidate = clampDayToMonth(
      monthStart.getUTCFullYear(),
      monthStart.getUTCMonth(),
      base.getUTCDate(),
    );
    await moveTo(toIsoDate(candidate));
  }

  function stepMonth(delta: number) {
    const target = addMonths(visibleMonth, delta);
    showMonth(target, defaultFocusFor(target, todayIso));
  }

  function goToToday() {
    const date = parseIsoDate(todayIso);
    if (!date) return;
    showMonth(startOfMonth(date), todayIso);
  }

  const canGoPrevious = $derived(isSupportedCalendarDate(addMonths(visibleMonth, -1)));
  const canGoNext = $derived(isSupportedCalendarDate(addMonths(visibleMonth, 1)));

  function selectEvent(event: EventCalendarEntryEvent) {
    onEventSelect?.(event);
    overflowOpen = false;
  }

  type EventCalendarEntryEvent = EventCalendarDayEntry['event'];

  function eventControls(cell: HTMLElement): HTMLElement[] {
    return [...cell.querySelectorAll<HTMLElement>('[data-event-control]')];
  }

  async function enterCell(cell: HTMLElement, iso: string) {
    actionableIso = iso;
    await tick();
    eventControls(cell)[0]?.focus();
  }

  function handleControlKeydown(event: KeyboardEvent, cell: HTMLElement, control: HTMLElement) {
    if (event.key === 'Escape') {
      event.preventDefault();
      actionableIso = undefined;
      cell.querySelector<HTMLElement>('[data-day]')?.focus();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const stops = [cell.querySelector<HTMLElement>('[data-day]'), ...eventControls(cell)].filter(
      (stop): stop is HTMLElement => stop !== null,
    );
    const target = stops[stops.indexOf(control) + (event.key === 'ArrowRight' ? 1 : -1)];
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  async function handleGridKeydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const cell = target.closest<HTMLElement>('[data-cell-iso]');
    if (!cell) return;
    const control = target.closest<HTMLElement>('[data-event-control]');
    if (control) {
      handleControlKeydown(event, cell, control);
      return;
    }
    if (!target.matches('[data-day]')) return;
    const iso = cell.dataset['cellIso']!;
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        await moveByDays(-1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        await moveByDays(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        await moveByDays(-7);
        break;
      case 'ArrowDown':
        event.preventDefault();
        await moveByDays(7);
        break;
      case 'Home':
        event.preventDefault();
        await moveTo(toIsoDate(startOfWeek(parseIsoDate(iso) ?? visibleMonth, weekStart)));
        break;
      case 'End':
        event.preventDefault();
        await moveTo(
          toIsoDate(addDays(startOfWeek(parseIsoDate(iso) ?? visibleMonth, weekStart), 6)),
        );
        break;
      case 'PageUp':
        event.preventDefault();
        await moveByMonths(-1);
        break;
      case 'PageDown':
        event.preventDefault();
        await moveByMonths(1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        selectedIso = iso;
        onDaySelect?.(iso);
        if (cell.querySelector('[data-event-control]')) await enterCell(cell, iso);
        break;
      default:
        break;
    }
  }

  function handleCellFocusIn(event: FocusEvent, iso: string) {
    focusedIso = iso;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('[data-event-control]')) {
      actionableIso = iso;
    }
  }

  function handleCellFocusOut(event: FocusEvent) {
    const cell = event.currentTarget as HTMLElement;
    const next = event.relatedTarget;
    if (next instanceof Node && cell.contains(next)) return;
    actionableIso = undefined;
  }

  function toggleOverflow(iso: string, anchor: HTMLElement) {
    if (overflowOpen && overflowIso === iso) {
      overflowOpen = false;
      return;
    }
    overflowIso = iso;
    overflowAnchor = anchor;
    overflowOpen = true;
  }
</script>

{#snippet chip(entry: EventCalendarDayEntry, tabindex: number | undefined)}
  {const event = $derived(entry.event)}
  {const tone = $derived(toneOf(event.tone))}
  <li
    class="cinder-event-calendar__event"
    data-tone={tone}
    data-continues-before={entry.isStart ? undefined : ''}
    data-continues-after={entry.isEnd ? undefined : ''}
  >
    {#if event.href}
      <a
        class="cinder-event-calendar__control"
        href={event.href}
        {tabindex}
        data-event-control
        onclick={() => selectEvent(event)}
      >
        {@render chipBody(entry, tone)}
      </a>
    {:else}
      <button
        type="button"
        class="cinder-event-calendar__control"
        {tabindex}
        data-event-control
        onclick={() => selectEvent(event)}
      >
        {@render chipBody(entry, tone)}
      </button>
    {/if}
  </li>
{/snippet}

{#snippet chipBody(entry: EventCalendarDayEntry, tone: EventCalendarTone)}
  <span class="cinder-event-calendar__dot" data-shape={TONE_SHAPES[tone]} aria-hidden="true"></span>
  {#if entry.timeLabel}
    <time class="cinder-event-calendar__time" datetime={entry.event.start}>{entry.timeLabel}</time>
  {/if}
  <span
    class="cinder-event-calendar__title"
    title={entry.timeLabel ? `${entry.timeLabel} ${entry.event.title}` : entry.event.title}
    >{entry.event.title}</span
  >
  {#if !entry.isStart}
    <span class="cinder-sr-only">(continues from previous day)</span>
  {/if}
  {#if !entry.isEnd}
    <span class="cinder-sr-only">(continues to next day)</span>
  {/if}
{/snippet}

<div
  {...rest}
  id={rootId}
  role="group"
  aria-label={label}
  data-layout={layout}
  class={classNames('cinder-event-calendar', className)}
>
  {#if layout === 'days'}
    <EventCalendarDayColumns
      {rootId}
      bind:startDate
      {dayCount}
      {todayIso}
      timeZone={zone}
      {events}
      {weekStart}
      {locale}
      headingLevel={titleLevel}
      {toolbar}
      {toolbarVisible}
      {emptyDaysVisible}
      {dayLabel}
      {timeLabel}
      {todayLabel}
      {previousDaysLabel}
      {nextDaysLabel}
      {allDayLabel}
      emptyLabel={emptyLabel ?? 'No events on these days'}
      {onStartDateChange}
      onEventSelect={selectEvent}
    />
  {:else}
    {@render monthView()}
  {/if}
</div>

{#snippet monthView()}
  <div class="cinder-event-calendar__toolbar">
    <svelte:element this={titleTag} id={titleId} class="cinder-event-calendar__heading">
      {monthLabel}
    </svelte:element>
    <div class="cinder-event-calendar__navigation">
      <Button
        variant="ghost"
        iconOnly
        label={previousMonthLabel}
        disabled={!canGoPrevious}
        onclick={() => stepMonth(-1)}
      >
        {#snippet leadingIcon()}<ChevronLeft class="cinder-icon-sm" aria-hidden="true" />{/snippet}
      </Button>
      <Button
        variant="ghost"
        iconOnly
        label={nextMonthLabel}
        disabled={!canGoNext}
        onclick={() => stepMonth(1)}
      >
        {#snippet leadingIcon()}<ChevronRight class="cinder-icon-sm" aria-hidden="true" />{/snippet}
      </Button>
      <Button variant="secondary" label={todayLabel} onclick={goToToday} />
    </div>
  </div>

  <VisuallyHiddenLiveRegion message={announcement} priority="polite" />

  {#if showGrid}
    <div
      id={gridId}
      class="cinder-event-calendar__grid"
      role="grid"
      aria-labelledby={titleId}
      tabindex="-1"
      onkeydown={handleGridKeydown}
    >
      <div role="row" class="cinder-event-calendar__row cinder-event-calendar__weekdays">
        {#each weekdays as weekday (weekday.index)}
          <div role="columnheader" class="cinder-event-calendar__weekday">
            <span aria-hidden="true">{weekday.short}</span>
            <span class="cinder-sr-only">{weekday.long}</span>
          </div>
        {/each}
      </div>
      {#each rows as row, rowIndex (rowIndex)}
        <div role="row" class="cinder-event-calendar__row">
          {#each row as cell, cellIndex (cell.iso || cellIndex)}
            {#if cell.iso}
              <div
                role="gridcell"
                class="cinder-event-calendar__cell"
                data-cell-iso={cell.iso}
                data-outside={cell.inMonth ? undefined : ''}
                data-today={cell.iso === todayIso ? '' : undefined}
                data-selected={cell.iso === selectedIso ? '' : undefined}
                aria-selected={selectedIso === undefined ? undefined : cell.iso === selectedIso}
                onfocusin={(event) => handleCellFocusIn(event, cell.iso)}
                onfocusout={handleCellFocusOut}
              >
                <button
                  type="button"
                  id={dayButtonId(cell.iso)}
                  class="cinder-event-calendar__day"
                  data-day
                  data-focused={cell.iso === focusedIso ? '' : undefined}
                  aria-current={cell.iso === todayIso ? 'date' : undefined}
                  aria-label={cell.ariaLabel}
                  tabindex={cell.iso === focusedIso ? 0 : -1}
                  onclick={() => {
                    focusedIso = cell.iso;
                    selectedIso = cell.iso;
                    onDaySelect?.(cell.iso);
                  }}
                >
                  <span class="cinder-event-calendar__day-number" aria-hidden="true"
                    >{cell.day}</span
                  >
                </button>
                {#if cell.entries.length > 0}
                  <ul class="cinder-event-calendar__events">
                    {#each cell.entries.slice(0, visibleEventLimit) as entry (entry.key)}
                      {@render chip(entry, actionableIso === cell.iso ? 0 : -1)}
                    {/each}
                    {#if cell.entries.length > visibleEventLimit}
                      <li class="cinder-event-calendar__more">
                        <Button
                          variant="link"
                          size="xs"
                          label={moreLabel(cell.entries.length - visibleEventLimit)}
                          tabindex={actionableIso === cell.iso ? 0 : -1}
                          data-event-control
                          onclick={(event: MouseEvent) =>
                            toggleOverflow(cell.iso, event.currentTarget as HTMLElement)}
                        />
                      </li>
                    {/if}
                  </ul>
                {/if}
              </div>
            {:else}
              <div
                role="gridcell"
                class="cinder-event-calendar__cell"
                data-outside
                aria-hidden="true"
              ></div>
            {/if}
          {/each}
        </div>
      {/each}
    </div>

    {#if overflowCell}
      {#key overflowCell.iso}
        <Popover
          bind:open={overflowOpen}
          triggerRef={overflowAnchor}
          placement="bottom-start"
          focusManagement="panel"
          ariaLabelledby={moreTitleId}
          class="cinder-event-calendar__more-panel"
          onExitComplete={() => {
            if (!overflowOpen) overflowIso = undefined;
          }}
        >
          <svelte:element this={subTag} id={moreTitleId} class="cinder-event-calendar__more-title">
            {overflowFormat.format(parseIsoDate(overflowCell.iso)!)}
          </svelte:element>
          <ul class="cinder-event-calendar__events">
            {#each overflowCell.entries as entry (entry.key)}
              {@render chip(entry, undefined)}
            {/each}
          </ul>
        </Popover>
      {/key}
    {/if}
  {/if}

  {#if showAgenda}
    <div id={agendaId} class="cinder-event-calendar__agenda">
      {#if agendaDays.length === 0}
        <p class="cinder-event-calendar__empty">{emptyLabel ?? 'No events this month'}</p>
      {:else}
        <ol class="cinder-event-calendar__agenda-days" aria-labelledby={titleId}>
          {#each agendaDays as cell (cell.iso)}
            <li
              class="cinder-event-calendar__agenda-day"
              data-today={cell.iso === todayIso ? '' : undefined}
            >
              <svelte:element this={subTag} class="cinder-event-calendar__agenda-heading">
                <time datetime={cell.iso} aria-current={cell.iso === todayIso ? 'date' : undefined}
                  >{agendaFormat.format(parseIsoDate(cell.iso)!)}</time
                >
                {#if cell.iso === todayIso}
                  <span class="cinder-event-calendar__today-marker">(today)</span>
                {/if}
              </svelte:element>
              <ul class="cinder-event-calendar__events">
                {#each cell.entries as entry (entry.key)}
                  {@render chip(entry, undefined)}
                {/each}
              </ul>
            </li>
          {/each}
        </ol>
      {/if}
    </div>
  {/if}
{/snippet}
