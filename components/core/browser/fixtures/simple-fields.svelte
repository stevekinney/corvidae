<!--
  One form holding the seven fields that submit without script (COR-3459), with a locked and a
  disabled case beside them. It reads no browser global, so `unhydrated-simple-fields.playwright.ts`
  renders this file on the server and serves the HTML without scripts, and the fixture host mounts it
  for the hydrated case.
-->
<script lang="ts">
  import {
    ColorField,
    DurationField,
    NumberInput,
    Rating,
    Slider,
    TimeField,
    Toggle,
  } from '@lostgradient/cinder';

  const zones = ['UTC', 'Europe/Paris'];
</script>

<form action="/server-rendered/simple-fields/save" method="post">
  <NumberInput id="quantity" name="quantity" label="Quantity" value={3} />
  <NumberInput id="total" name="total" label="Total" value={1234.5} />
  <NumberInput id="frozen" name="frozen" label="Frozen" value={1} disabled />
  <TimeField
    id="starts"
    name="starts"
    label="Starts"
    value="09:30"
    timezones={zones}
    timezone="UTC"
  />
  <TimeField
    id="opens"
    name="opens"
    label="Opens"
    value="08:00"
    timezones={zones}
    timezone="UTC"
    readonly
  />
  <ColorField id="accent" name="accent" aria-label="Accent" value="#ff0000" />
  <Slider label="Volume" name="volume" value={30} />
  <Slider label="Price" name="price" mode="range" value={[20, 80]} />
  <Rating id="score" name="score" label="Score" value={3} />
  <Rating id="half" name="half" label="Half score" value={1.5} precision="half" />
  <Rating id="shown" name="shown" label="Average" value={4} readonly />
  <Rating id="unrated" name="unrated" label="Unrated" value={0} />
  <Toggle id="alerts" name="alerts" label="Alerts" value="yes" />
  <Toggle id="locked" name="locked" label="Locked" value="yes" checked readonly />
  <Toggle id="off" name="off" label="Off" checked disabled />
  <Toggle id="waiting" name="waiting" label="Waiting" value="yes" checked pending />
  <TimeField
    id="shut"
    name="shut"
    label="Shut"
    value="10:00"
    timezones={zones}
    timezone="UTC"
    disabled
  />
  <ColorField id="faded" name="faded" aria-label="Faded" value="#0000ff" disabled />
  <Slider label="Muted" name="muted" value={10} disabled />
  <Rating id="closed" name="closed" label="Closed" value={2} disabled />
  <DurationField id="never" name="never" label="Never" value={60000} disabled />
  <DurationField id="timeout" name="timeout" label="Timeout" value={60000} />
  <button type="submit">Save</button>
</form>
