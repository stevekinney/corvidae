<script lang="ts">
  /**
   * The `days` layout of EventCalendar: a run of days side by side, each a named region with its
   * entries stacked as all-day, then timed, then marked. Its stylesheet turns the columns into a
   * list in a narrow container, so nothing here measures the page.
   */
  import { untrack } from 'svelte';
  import {
    addDays,
    isSupportedCalendarDate,
    parseIsoDate,
    startOfWeek,
    toIsoDate,
  } from '@lostgradient/foundation/_internal/calendar-date.ts';
  import VisuallyHiddenLiveRegion from '@lostgradient/foundation/components/_visually-hidden-live-region.svelte';
  import { ChevronLeft, ChevronRight } from '@lostgradient/foundation/components/icons/index.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import {
    describeEventCount,
    placeEvents,
    type EventCalendarDayEntry,
  } from './event-calendar-days.ts';
  import type { EventCalendarEvent, EventCalendarProps } from './event-calendar.types.ts';

  type EventCalendarLook = 'all-day' | 'timed' | 'marked';

  const LOOKS: readonly EventCalendarLook[] = ['all-day', 'timed', 'marked'];
  const DEFAULT_DAY_COUNT = 7;
  const MAXIMUM_DAY_COUNT = 14;

  let {
    rootId,
    startDate = $bindable(),
    dayCount,
    todayIso,
    timeZone,
    events,
    weekStart,
    locale,
    headingLevel,
    toolbar,
    toolbarVisible,
    emptyDaysVisible,
    dayLabel,
    timeLabel,
    todayLabel,
    previousDaysLabel,
    nextDaysLabel,
    allDayLabel,
    emptyLabel,
    onStartDateChange,
    onEventSelect,
  }: {
    rootId: string;
    startDate: string | undefined;
    dayCount: number;
    toolbar: EventCalendarProps['toolbar'];
    dayLabel: EventCalendarProps['dayLabel'];
    timeLabel: EventCalendarProps['timeLabel'];
    onStartDateChange: EventCalendarProps['onStartDateChange'];
    todayIso: string;
    /** A zone the runtime knows, or `undefined` for the host's own. */
    timeZone: string | undefined;
    events: EventCalendarEvent[];
    weekStart: number;
    locale: string;
    headingLevel: number;
    toolbarVisible: boolean;
    emptyDaysVisible: boolean;
    todayLabel: string;
    previousDaysLabel: string;
    nextDaysLabel: string;
    allDayLabel: string;
    emptyLabel: string;
    onEventSelect: (event: EventCalendarEvent) => void;
  } = $props();

  const count = $derived(
    Number.isInteger(dayCount) && dayCount >= 1 && dayCount <= MAXIMUM_DAY_COUNT
      ? dayCount
      : DEFAULT_DAY_COUNT,
  );

  // Whole weeks open on the first day of today's week; any other run of days opens on today.
  function startFor(iso: string): string {
    const date = parseIsoDate(iso);
    return date && count % 7 === 0 ? toIsoDate(startOfWeek(date, weekStart)) : iso;
  }

  let visibleStart = $state(
    untrack(() => (startDate && parseIsoDate(startDate) ? startDate : startFor(todayIso))),
  );

  // A controlled `startDate` moves the view; an invalid or missing value leaves it alone.
  $effect(() => {
    const next = startDate;
    if (!next || !parseIsoDate(next)) return;
    untrack(() => (visibleStart = next));
  });

  const start = $derived(parseIsoDate(visibleStart)!);

  function canShow(first: Date): boolean {
    return isSupportedCalendarDate(first) && isSupportedCalendarDate(addDays(first, count - 1));
  }

  function show(next: Date) {
    if (!canShow(next)) return;
    const iso = toIsoDate(next);
    if (iso === visibleStart) return;
    visibleStart = iso;
    startDate = iso;
    onStartDateChange?.(iso);
  }

  const showPrevious = () => show(addDays(start, -count));
  const showNext = () => show(addDays(start, count));
  const showToday = () => show(parseIsoDate(startFor(todayIso)) ?? start);

  const rangeLabel = $derived(
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).formatRange(start, addDays(start, count - 1)),
  );

  const dayFormat = $derived(
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  );
  const timeFormat = $derived(
    new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone }),
  );

  function timeOf({ event, startInstant, endInstant, multiDay }: EventCalendarDayEntry): string {
    if (!startInstant) return '';
    const ends = endInstant !== undefined && endInstant.getTime() !== startInstant.getTime();
    if (timeLabel) {
      return timeLabel(event, { start: startInstant, ...(ends ? { end: endInstant } : {}) });
    }
    if (!ends) return timeFormat.format(startInstant);
    // `formatRange` adds both dates to a range that crosses midnight, which the days already say.
    const sameDay = !multiDay && dayKey(startInstant) === dayKey(endInstant);
    return sameDay
      ? timeFormat.formatRange(startInstant, endInstant)
      : `${timeFormat.format(startInstant)} – ${timeFormat.format(endInstant)}`;
  }

  const dayKeyFormat = $derived(new Intl.DateTimeFormat('en-US', { timeZone }));
  const dayKey = (instant: Date) => dayKeyFormat.format(instant);

  function lookOf(entry: EventCalendarDayEntry): EventCalendarLook {
    if (entry.event.marked === true) return 'marked';
    return entry.allDay ? 'all-day' : 'timed';
  }

  const days = $derived.by(() => {
    const dates = Array.from({ length: count }, (_, index) => addDays(start, index)).filter(
      isSupportedCalendarDate,
    );
    const placed = placeEvents(
      events,
      visibleStart,
      toIsoDate(dates.at(-1) ?? start),
      (instant) => timeFormat.format(instant),
      timeZone,
    );
    return dates.map((date) => {
      const iso = toIsoDate(date);
      const today = iso === todayIso;
      // `placeEvents` already orders each look, so this only stacks the three.
      const entries = (placed.get(iso) ?? []).toSorted(
        (left, right) => LOOKS.indexOf(lookOf(left)) - LOOKS.indexOf(lookOf(right)),
      );
      return { iso, today, entries, label: dayLabel?.({ date: iso, today }), date };
    });
  });

  const eventCount = $derived(
    new Set(days.flatMap((day) => day.entries.map((entry) => entry.key))).size,
  );

  const headingTag = $derived(`h${headingLevel}`);
  const dayHeadingTag = $derived(
    `h${toolbarVisible && !toolbar ? headingLevel + 1 : headingLevel}`,
  );

  // Announce the new days, never the first render. The count is read here so the effect also
  // re-runs when events change, but only a change of days speaks.
  let announcement = $state('');
  let lastAnnouncedStart = untrack(() => visibleStart);
  $effect(() => {
    const text = `${rangeLabel}, ${describeEventCount(eventCount)}`;
    if (visibleStart === lastAnnouncedStart) return;
    lastAnnouncedStart = visibleStart;
    announcement = text;
  });
</script>

{#snippet entryBody(entry: EventCalendarDayEntry, look: EventCalendarLook)}
  {const kind = $derived(entry.event.kind)}
  {const time = $derived(timeOf(entry))}
  {#if kind && look !== 'marked'}
    <span class="cinder-sr-only">{kind}</span>
  {/if}
  {#if look === 'all-day' || time || (look === 'marked' && kind)}
    <span class="cinder-event-calendar__entry-meta">
      {#if look === 'marked' && kind}
        <span>{kind}</span>
      {/if}
      {#if look === 'all-day'}
        <span>{allDayLabel}</span>
      {:else if time}
        <time datetime={entry.event.start}>{time}</time>
      {/if}
    </span>
  {/if}
  <span class="cinder-event-calendar__entry-title">{entry.event.title}</span>
  {#if !entry.isStart}
    <span class="cinder-sr-only">(continues from previous day)</span>
  {/if}
  {#if !entry.isEnd}
    <span class="cinder-sr-only">(continues to next day)</span>
  {/if}
{/snippet}

{#if toolbarVisible}
  {#if toolbar}
    {@render toolbar({
      label: rangeLabel,
      previous: showPrevious,
      next: showNext,
      today: showToday,
    })}
  {:else}
    <div class="cinder-event-calendar__toolbar">
      <svelte:element this={headingTag} class="cinder-event-calendar__heading">
        {rangeLabel}
      </svelte:element>
      <div class="cinder-event-calendar__navigation">
        <Button
          variant="ghost"
          iconOnly
          label={previousDaysLabel}
          disabled={!canShow(addDays(start, -count))}
          onclick={showPrevious}
        >
          {#snippet leadingIcon()}<ChevronLeft
              class="cinder-icon-sm"
              aria-hidden="true"
            />{/snippet}
        </Button>
        <Button
          variant="ghost"
          iconOnly
          label={nextDaysLabel}
          disabled={!canShow(addDays(start, count))}
          onclick={showNext}
        >
          {#snippet leadingIcon()}<ChevronRight
              class="cinder-icon-sm"
              aria-hidden="true"
            />{/snippet}
        </Button>
        <Button variant="secondary" label={todayLabel} onclick={showToday} />
      </div>
    </div>
  {/if}
{/if}

<VisuallyHiddenLiveRegion message={announcement} priority="polite" />

<div
  class="cinder-event-calendar__days"
  data-empty-days={emptyDaysVisible ? 'visible' : 'hidden'}
  style:--_cinder-event-calendar-day-count={days.length}
>
  {#each days as day (day.iso)}
    {const headingId = $derived(`${rootId}-day-${day.iso}`)}
    <section
      class="cinder-event-calendar__day-column"
      aria-labelledby={headingId}
      data-day-date={day.iso}
      data-today={day.today ? '' : undefined}
      data-empty={day.entries.length === 0 ? '' : undefined}
    >
      <svelte:element
        this={dayHeadingTag}
        id={headingId}
        class="cinder-event-calendar__day-heading"
      >
        <time datetime={day.iso} aria-current={day.today ? 'date' : undefined}>
          {#if day.label !== undefined}
            {day.label}
          {:else if day.today}
            <span class="cinder-event-calendar__day-date">{dayFormat.format(day.date)},</span>
            today
          {:else}
            {dayFormat.format(day.date)}
          {/if}
        </time>
      </svelte:element>
      {#if day.entries.length > 0}
        <ul class="cinder-event-calendar__entries">
          {#each day.entries as entry (entry.key)}
            {const look = $derived(lookOf(entry))}
            <li
              class="cinder-event-calendar__entry"
              data-look={look}
              data-continues-before={entry.isStart ? undefined : ''}
              data-continues-after={entry.isEnd ? undefined : ''}
            >
              {#if entry.event.href}
                <a
                  class="cinder-event-calendar__entry-control"
                  href={entry.event.href}
                  data-event-control
                  onclick={() => onEventSelect(entry.event)}
                >
                  {@render entryBody(entry, look)}
                </a>
              {:else}
                <button
                  type="button"
                  class="cinder-event-calendar__entry-control"
                  data-event-control
                  onclick={() => onEventSelect(entry.event)}
                >
                  {@render entryBody(entry, look)}
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/each}
  {#if eventCount === 0 && !emptyDaysVisible}
    <p class="cinder-event-calendar__empty cinder-event-calendar__days-empty">{emptyLabel}</p>
  {/if}
</div>
