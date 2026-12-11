/** How long the host waits between alarms while any run is open: well under the 5-second claim renewal. */
export const ALARM_CADENCE_MILLISECONDS = 500;

/** The soonest an alarm is set after the clock has already passed the time the engine named. */
export const MINIMUM_ALARM_DELAY_MILLISECONDS = 50;

/** How long a completed `retained` run is kept before an alarm-driven maintenance run sweeps it. */
export const RETENTION_MILLISECONDS = 2_000;

/** The backoff before the second attempt of the `flaky` activity. */
export const RETRY_BACKOFF_MILLISECONDS = 1_000;
