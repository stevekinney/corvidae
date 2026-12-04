/** A SQLite-backed Durable Object that only holds storage: its tests reach it with helpers. */
export class SqlObject {
  constructor(readonly state: unknown) {}
}
