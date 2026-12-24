<!--
  DatePicker and DateRangeField inside native forms (COR-3461). It reads no browser global, so
  `unhydrated-date-fields.playwright.ts` renders this file on the server and serves the HTML without
  scripts, and the fixture host mounts it for the hydrated cases.
-->
<script lang="ts">
  import { DatePicker, DateRangeField } from '@lostgradient/cinder';
</script>

<form id="empty" action="/server-rendered/date-fields/empty" method="post">
  <DatePicker id="due" name="due" label="Due" required />
  <DateRangeField id="stay" name="stay" label="Stay" presetsVisible={false} required />
  <DatePicker id="at" name="at" label="At" granularity="minute" />
  <DatePicker id="note" name="note" label="Note" />
  <DatePicker id="off" name="off" label="Off" value="2026-06-10" disabled />
  <DateRangeField
    id="away"
    name="away"
    label="Away"
    value={{ start: '2026-06-10', end: '2026-06-12' }}
    presetsVisible={false}
    disabled
  />
  <button type="submit">Send empty form</button>
</form>

<form id="filled" action="/server-rendered/date-fields/filled" method="post">
  <DatePicker id="when" name="when" label="When" value="2026-06-10" />
  <DateRangeField
    id="trip"
    name="trip"
    label="Trip"
    value={{ start: '2026-06-10', end: '2026-06-12' }}
    presets={[
      { id: 'july', label: 'July', resolve: () => ({ start: '2026-07-01', end: '2026-07-31' }) },
    ]}
  />
  <button type="reset">Reset</button>
  <button type="submit">Send filled form</button>
</form>
