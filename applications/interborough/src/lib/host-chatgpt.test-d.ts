/**
 * The page's ChatGPT status holds every field of the host's, with the same values (COR-3255): a
 * field the host adds and the page's schema does not read is a type error here.
 */
import type { ChatgptStatus } from '../host/chatgpt-plan.ts';
import type { ChatgptConnection } from './host-chatgpt.ts';

/** `true` only when each type names what the other does, optional fields included. */
type Same<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? true
    : false;

type Mutable<Value> = Value extends readonly (infer Item)[]
  ? Mutable<Item>[]
  : Value extends object
    ? { -readonly [Key in keyof Value]: Mutable<Value[Key]> }
    : Value;

/** What the schema infers allows `undefined` for an absent field; the host's type leaves it out. */
type Present<Value> = { [Key in keyof Value]: Exclude<Value[Key], undefined> };

export const fields: Same<keyof ChatgptConnection, keyof ChatgptStatus> = true;
export const values: Same<
  Present<Mutable<ChatgptConnection>>,
  Present<Mutable<ChatgptStatus>>
> = true;
