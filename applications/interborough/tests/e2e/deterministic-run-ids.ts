/**
 * Gives every run the seeded fixtures start a fixed id. The engine draws a random UUID for a run
 * that names none, and that id reaches the page (the Runs list and the run page) and the host's
 * storage keys (`attr:<id>`, `async-act:v1:<id>:...`, `wf:<id>`), which the Storage tab lists. Two
 * hosts booted from one revision then drew different screens, and a design comparison of identical
 * sources reported a change no code made (COR-3148).
 *
 * The id is the workflow's name and its ordinal among the runs of that name the fixtures started,
 * which is stable because the seeders start their runs one after another. A seeder that names an
 * id keeps it. A run a workflow starts itself (a child) is not seeded through here.
 */
/** `engine`, whose `start` fills in an id the seeders left out. Every other member is untouched. */
export function withDeterministicRunIds<Engine extends object>(engine: Engine): Engine {
  const ordinals = new Map<string, number>();
  return new Proxy(engine, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (property !== 'start' || typeof member !== 'function') {
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return (name: string, input: unknown, options?: { id?: string }) => {
        if (options?.id !== undefined) return member.call(target, name, input, options);
        const ordinal = (ordinals.get(name) ?? 0) + 1;
        ordinals.set(name, ordinal);
        const id = `seed-${name}-${String(ordinal)}`;
        return member.call(target, name, input, { ...options, id });
      };
    },
  });
}
