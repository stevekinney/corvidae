/**
 * The types of `bureau.settings` (COR-1710).
 *
 * @module settings-types
 */

import type { HiddenModel } from '../agent-models.ts';
import type {
  SettingApply,
  SettingKey,
  SettingLockReason,
  SettingsValues,
} from './settings-schema.ts';

/** How one key stands: how it applies, whether the deployment locked it, and whether a stored value waits for a restart. */
export interface SettingKeyState {
  readonly apply: SettingApply;
  /** Named in {@link SettingsOptions.locked}: the store may not override the code option. */
  readonly locked: boolean;
  /** Why the key is locked; present exactly when {@link SettingKeyState.locked} is `true`. */
  readonly lockReason?: SettingLockReason;
  /**
   * Why this build did not apply the key's stored value (it names a setting value this build
   * refuses, such as the `catalog` decision model that no longer exists); the key then has its
   * code default. Absent when nothing stored for the key was dropped.
   */
  readonly problem?: string;
  /** A `restart` key whose stored value differs from the value this process booted with. */
  readonly pendingRestart: boolean;
}

/** What `bureau.settings.get()` reports. */
export interface SettingsSnapshot {
  /** Each key's value: the stored value where the store has one and the key is not locked, else the code default. */
  readonly values: SettingsValues;
  /**
   * Each key's value as it applies (COR-2009): its {@link SettingsSnapshot.values} entry, or where
   * that is absent, the value the Bureau applies when nothing sets the key, such as a 7-day event
   * window or the engine's 5-minute retention sweep. A screen shows it for an unset key ("Default:
   * 7 days") rather than "Not set". Like `values`, a `restart` key reports its stored value while
   * it waits for a restart. A key whose unset state has no one value (no model policy, no
   * summarizer, the memory policy's own windows) is absent here too; its description in the schema
   * says what unset means.
   */
  readonly effective: SettingsValues;
  /**
   * Each key's value as this process runs it: its {@link SettingsSnapshot.values} entry for a
   * `live` key, and for a `restart` key the value it booted with, which a saved change waits to
   * replace. Like `values`, a key nothing set at boot is absent. A `restart` key whose saved value
   * is reverted to this one (an update writing it, or `null` where it is absent) no longer waits for
   * a restart.
   */
  readonly running: SettingsValues;
  /** How many times the stored record has changed; `0` before the first change. */
  readonly revision: number;
  /** Whether the record survives the process: `false` for a Bureau without persistent storage. */
  readonly persisted: boolean;
  readonly keys: Readonly<Record<SettingKey, SettingKeyState>>;
}

/** Why an update was refused. Nothing is written for any of them. */
export type SettingsRejectionReason = 'locked' | 'stale-revision' | 'unknown-key' | 'invalid-value';

/** What `bureau.settings.update()` returns. It never throws for a patch it refuses. */
export type SettingsUpdateResult =
  | {
      readonly outcome: 'applied';
      /** The record's revision after the change. */
      readonly revision: number;
      /** The `restart` keys the change set, which take effect at the next `createBureau`. */
      readonly pendingRestart: readonly SettingKey[];
    }
  | {
      readonly outcome: 'rejected';
      readonly reason: SettingsRejectionReason;
      /** The keys the refusal names: unknown, locked, or invalid ones; every patched key for `stale-revision`. */
      readonly keys: readonly string[];
      readonly message: string;
      /** The record's revision now. */
      readonly currentRevision: number;
    };

/** What `update` takes besides the patch. */
export interface SettingsUpdateOptions {
  /** The revision the patch was written against. A record that has changed since refuses it with `stale-revision`. */
  readonly expectedRevision: number;
  /** Who is changing the settings, recorded on the `settings.changed` audit record. */
  readonly principal?: string | undefined;
  /** The catalog rows this caller may not read: a key naming one is refused as naming no row. */
  readonly hides?: HiddenModel | undefined;
}

/** One change, as `subscribe` reports it: the new revision and the keys it changed. */
export interface SettingsChange {
  readonly revision: number;
  readonly keys: readonly SettingKey[];
}

/** `bureau.settings`: the deployment's runtime settings, editable while it runs. */
export interface BureauSettings {
  /** Every key's value and state, and the record's revision. */
  get(): Promise<SettingsSnapshot>;
  /** {@link settingsSchema} as JSON Schema 2020-12. */
  schema(): Record<string, unknown>;
  /**
   * Changes the keys in `patch`, all or none. A `live` key takes effect at its next point of use
   * in this process, and in another process on the same store after its next maintenance pass; a
   * `restart` key at the next `createBureau`. A key patched to `null` loses its stored value, so its
   * code option applies again.
   */
  update(
    patch: Readonly<Record<string, unknown>>,
    options: SettingsUpdateOptions,
  ): Promise<SettingsUpdateResult>;
  /** Calls `listener` after every change this process applies, its own or one it re-read. Returns the unsubscribe. */
  subscribe(listener: (change: SettingsChange) => void): () => void;
}

/** {@link BureauOptions.settings}: which keys the store may not override, and why. */
export interface SettingsOptions {
  /**
   * Keys whose code option always applies, each with the reason it is held: `update` refuses them
   * with `locked`, a stored value is ignored, and `get` reports the reason as
   * {@link SettingKeyState.lockReason}. `deployment` is the reason for a key the deployment's own
   * code holds; `shared-storage` is for a key that processes sharing one store must agree on.
   */
  readonly locked?: Readonly<Partial<Record<SettingKey, SettingLockReason>>>;
}
