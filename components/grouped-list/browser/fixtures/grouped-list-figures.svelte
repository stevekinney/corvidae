<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
</script>

<!-- COR-3647: a face whose tabular figures widen the colon, with the lead's figures unset and set
     to proportional. -->
{#snippet rows()}
  <GroupedListItem data-testid="timed" timeWindow="4–6:30" timeCaption="starts 6:30">
    {#snippet title()}Sunken Ship{/snippet}
    {#snippet trailing()}6:30{/snippet}
  </GroupedListItem>
  <GroupedListItem data-testid="plain">
    {#snippet lead()}6:30{/snippet}
    {#snippet title()}Larimer Lantern{/snippet}
  </GroupedListItem>
{/snippet}

<div class="figures">
  <div data-testid="unset">
    <GroupedList aria-label="Unset">{@render rows()}</GroupedList>
  </div>
  <div data-testid="proportional" class="proportional">
    <GroupedList aria-label="Proportional">{@render rows()}</GroupedList>
  </div>
</div>

<style>
  /* A face made for this test, so no third-party font is in the repository: digits and a colon
     only, with a colon of 0.25em whose `tnum` form is 0.6em, as wide as its tabular digits.
     Every other character falls back. */
  @font-face {
    font-family: 'Wide Tabular Colon';
    src: url('data:font/ttf;base64,AAEAAAALAIAAAwAwR1NVQrlkwowAAAXYAAAAXk9TLzJFAEPxAAABOAAAAGBjbWFwAEwAxQAAAeQAAABEZ2x5Zkq7p0IAAAJcAAACSmhlYWQwGd0wAAAAvAAAADZoaGVhBXoB2wAAAPQAAAAkaG10eBwgBLUAAAGYAAAATGxvY2EG2gZHAAACKAAAADJtYXhwABsACgAAARgAAAAgbmFtZf0YGLgAAASoAAAAgXBvc3RTjvqDAAAFLAAAAKsAAQAAAAEAAHjK3x1fDzz1AAMD6AAAAADnVczKAAAAAOdVzMoAPAAAAhwCvAAAAAMAAgAAAAAAAAABAAADIP84AAACWAA8ADwCHAABAAAAAAAAAAAAAAAAAAAADgABAAAAGAAIAAIAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAMCGgGQAAUABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAD8/Pz8AAAAgADoDIP84AAADIADIAAAAAAAAAAAAAAAAAAAAIAABAfQAAAD6AAAA+gBBAiYAPAFeADwCJgA8AiYAPAImADwCJgA8AiYAPAImADwCJgA8AiYAPAJYADwAPAA8ADwAPAA8ADwAPAA8ADwA8AAAAAIAAAADAAAAFAADAAEAAAAUAAQAMAAAAAgACAACAAAAIAA5ADr//wAAACAAMAA6////4f/T/8gAAQAAAAAAAAAAAAAAAAAAABEAHgAqADcARABRAF4AawB4AIUAkgCfAKwAuQDGANMA4ADtAPoBBwEUASUAAAACAEEAAAC5AfQAAwAHAAAzNTMVAzUzFUF4eHh4eAF8eHgAAQA8AAAB6gK8AAMAADMRIRE8Aa4CvP1EAAABADwAAAEiArwAAwAAMxEzETzmArz9RAABADwAAAHqArwAAwAAMxEhETwBrgK8/UQAAAEAPAAAAeoCvAADAAAzESERPAGuArz9RAAAAQA8AAAB6gK8AAMAADMRIRE8Aa4CvP1EAAABADwAAAHqArwAAwAAMxEhETwBrgK8/UQAAAEAPAAAAeoCvAADAAAzESERPAGuArz9RAAAAQA8AAAB6gK8AAMAADMRIRE8Aa4CvP1EAAABADwAAAHqArwAAwAAMxEhETwBrgK8/UQAAAEAPAAAAeoCvAADAAAzESERPAGuArz9RAAAAQA8AAACHAK8AAMAADMRIRE8AeACvP1EAAABADwAAAIcArwAAwAAMxEhETwB4AK8/UQAAAEAPAAAAhwCvAADAAAzESERPAHgArz9RAAAAQA8AAACHAK8AAMAADMRIRE8AeACvP1EAAABADwAAAIcArwAAwAAMxEhETwB4AK8/UQAAAEAPAAAAhwCvAADAAAzESERPAHgArz9RAAAAQA8AAACHAK8AAMAADMRIRE8AeACvP1EAAABADwAAAIcArwAAwAAMxEhETwB4AK8/UQAAAEAPAAAAhwCvAADAAAzESERPAHgArz9RAAAAQA8AAACHAK8AAMAADMRIRE8AeACvP1EAAACAPAAAAFoAfQAAwAHAAAzNTMVAzUzFfB4eHh4eAF8eHgAAAAAAAQANgABAAAAAAABABIAAAABAAAAAAACAAcAEgADAAEECQABACQAGQADAAEECQACAA4APVdpZGUgVGFidWxhciBDb2xvblJlZ3VsYXIAVwBpAGQAZQAgAFQAYQBiAHUAbABhAHIAIABDAG8AbABvAG4AUgBlAGcAdQBsAGEAcgAAAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABgAAAADAB0AEwAUABUAFgAXABgAGQAaABsAHAECAQMBBAEFAQYBBwEIAQkBCgELAQwHemVyby50ZgZvbmUudGYGdHdvLnRmCHRocmVlLnRmB2ZvdXIudGYHZml2ZS50ZgZzaXgudGYIc2V2ZW4udGYIZWlnaHQudGYHbmluZS50Zghjb2xvbi50ZgAAAQAAAAoAHgAsAAFERkxUAAgABAAAAAD//wABAAAAAXRudW0ACAAAAAEAAAABAAQAAQAAAAEACAACABwACwAXAA0ADgAPABAAEQASABMAFAAVABYAAgABAAIADAAAAAA=')
      format('truetype');
  }

  .figures,
  .figures :global(*) {
    font-family: 'Wide Tabular Colon', sans-serif;
    /* The advances are the face's alone: no tracking, and none rounded to whole pixels. */
    letter-spacing: 0 !important;
    text-rendering: geometricPrecision;
  }

  .proportional {
    --cinder-grouped-list-item-lead-font-variant-numeric: proportional-nums;
  }
</style>
