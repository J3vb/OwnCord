/**
 * Peer identity pins as a set (encryption key per device).
 *
 * One account can be signed in on several devices, each with its own identity
 * keypair, so a peer is trusted for every key seen for them (TOFU per key), not
 * for one. The pin store holds ONE string per `{host}:{userId}`; this module
 * defines what that string means:
 *
 *   - a single key is stored as the bare base64 key, exactly what older clients
 *     wrote. A legacy pin therefore reads as a set of one with no migration
 *     step, and is only rewritten once a second key is added;
 *   - two or more keys are stored joined with `_`, oldest first. Identity keys
 *     are standard base64 (`+`, `/`, `=`, no `_`), so `_` never occurs inside a
 *     key and the split is unambiguous.
 *
 * The desktop pin store (`store_identity_pin` in `src-tauri/src/commands.rs`)
 * accepts 1-512 characters of `[A-Za-z0-9+/=_-]` and nothing else, so the set
 * is encoded in that alphabet and capped to fit: a raw P-256 key is 88 base64
 * characters, so 5 keys joined by 4 separators are 444 characters (<= 512),
 * while 6 would be 533. That is why the cap is 5.
 */

/** Most keys kept per peer. New unseen keys past this cap are blocked rather
 *  than silently evicting older genuine device keys.
 *  5 x 89 (- prefix + 88 b64) + 4 separators = 449 characters <= 512. */
export const MAX_PINS_PER_USER = 5;

/** Separator between keys in a multi-key slot. Not part of standard base64. */
const PIN_SEPARATOR = "_";

/** Prefix marking an auto-accepted secondary device key awaiting explicit review. */
const UNACK_PREFIX = "-";

/** Standard base64 (with padding), the alphabet identity keys use. */
const STD_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface DecodedPinSlot {
  readonly keys: readonly string[];
  readonly unacknowledged: ReadonlySet<string>;
}

/** Keys trusted for a peer, oldest first, plus the subset still unacknowledged.
 *  Null when `slot` holds an empty element or anything that is not valid
 *  optional-`-`-prefixed standard base64. */
export function decodePinSlotWithMeta(slot: string): DecodedPinSlot | null {
  const parts = slot.split(PIN_SEPARATOR);
  const keys: string[] = [];
  const seen = new Set<string>();
  const unacknowledged = new Set<string>();
  for (const part of parts) {
    const isUnack = part.startsWith(UNACK_PREFIX);
    const key = isUnack ? part.slice(UNACK_PREFIX.length) : part;
    if (!STD_BASE64.test(key)) return null;
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
    if (isUnack) unacknowledged.add(key);
    else unacknowledged.delete(key);
  }
  return { keys, unacknowledged };
}

/**
 * Keys trusted for a peer, oldest first. Null when `slot` is malformed.
 * @public
 */
export function decodePinSlot(slot: string): readonly string[] | null {
  return decodePinSlotWithMeta(slot)?.keys ?? null;
}

/** The string to store for `keys` (oldest first, at least one), preserving any
 *  leading `-` unacknowledged flags. */
export function encodePinSlotWithMeta(
  keys: readonly string[],
  unacknowledged: ReadonlySet<string>,
): string {
  return keys.map((k) => (unacknowledged.has(k) ? `${UNACK_PREFIX}${k}` : k)).join(PIN_SEPARATOR);
}

/**
 * The string to store for `keys` (oldest first, at least one).
 * @public
 */
export function encodePinSlot(keys: readonly string[]): string {
  return keys.join(PIN_SEPARATOR);
}

/** Whether `key` can be added to `keys` without exceeding `MAX_PINS_PER_USER`. */
export function canAddPin(keys: readonly string[], key: string): boolean {
  return keys.includes(key) || keys.length < MAX_PINS_PER_USER;
}

/** `keys` with `key` appended (newest last), dropping oldest only when a caller
 *  explicitly forces past `MAX_PINS_PER_USER`. Use `canAddPin` on automatic
 *  pin paths to refuse saturation instead of evicting older pins. */
export function withPin(keys: readonly string[], key: string): readonly string[] {
  if (keys.includes(key)) return keys;
  return [...keys, key].slice(-MAX_PINS_PER_USER);
}

/** `keys` without `key`. Unchanged (same array) when `key` is not there. */
export function withoutPin(keys: readonly string[], key: string): readonly string[] {
  return keys.includes(key) ? keys.filter((k) => k !== key) : keys;
}

/** Return the subset of `unacknowledged` remaining after explicitly confirming
 *  `acknowledgedKey` (or all keys when `acknowledgedKey` is omitted). */
export function acknowledgePins(
  unacknowledged: ReadonlySet<string>,
  acknowledgedKey?: string,
): ReadonlySet<string> {
  if (acknowledgedKey === undefined) return new Set();
  if (!unacknowledged.has(acknowledgedKey)) return unacknowledged;
  const next = new Set(unacknowledged);
  next.delete(acknowledgedKey);
  return next;
}

/** Every key trusted for a pinned peer. `pins` is only present on a lookup
 *  that holds more than one key; `pin` is always the newest. */
export function trustedPins(lookup: {
  readonly pin: string;
  readonly pins?: readonly string[];
}): readonly string[] {
  return lookup.pins ?? [lookup.pin];
}

export interface StoreIdentityPinOptions {
  /** Mark a newly appended key as unacknowledged (persisted across calls). */
  readonly unacknowledged?: boolean;
  /** Explicitly allow replacing/evicting oldest pin when the slot is already at MAX_PINS_PER_USER (e.g., manual re-pin). */
  readonly allowEvict?: boolean;
}

export type IdentityPinLookup =
  | {
      readonly status: "pinned";
      readonly pin: string;
      readonly pins?: readonly string[];
      readonly unacknowledged?: ReadonlySet<string>;
    }
  | { readonly status: "unpinned" }
  | { readonly status: "unavailable" };

export type ReadableIdentityPinLookup = Exclude<IdentityPinLookup, { status: "unavailable" }>;

/** Compute the next encoded slot string when adding `pin`, or null if refused by cap. */
export function computeNextPinSlot(
  keys: readonly string[],
  unacknowledged: ReadonlySet<string>,
  pin: string,
  options?: StoreIdentityPinOptions,
): string | null {
  const alreadyPinned = keys.includes(pin);
  if (!alreadyPinned && keys.length >= MAX_PINS_PER_USER && options?.allowEvict !== true) {
    return null;
  }
  const nextKeys = withPin(keys, pin);
  let nextUnack = unacknowledged;
  if (alreadyPinned) {
    if (options?.unacknowledged !== true) nextUnack = acknowledgePins(unacknowledged, pin);
  } else if (options?.unacknowledged === true) {
    nextUnack = new Set(unacknowledged).add(pin);
  } else if (options?.allowEvict === true) {
    nextUnack = acknowledgePins(unacknowledged, pin);
  }
  const nextKeySet = new Set(nextKeys);
  const prunedUnack = new Set([...nextUnack].filter((k) => nextKeySet.has(k)));
  return encodePinSlotWithMeta(nextKeys, prunedUnack);
}

/** Decode a raw pinned string into an `IdentityPinLookup`, or null when unreadable. */
export function parseIdentityPinLookup(rawPin: string): IdentityPinLookup | null {
  const decoded = decodePinSlotWithMeta(rawPin);
  if (decoded === null) return null;
  const { keys, unacknowledged } = decoded;
  const [only] = keys;
  const newest = keys[keys.length - 1];
  if (newest === undefined) return { status: "unpinned" };
  const unackField = unacknowledged.size > 0 ? { unacknowledged } : {};
  return keys.length === 1 && only !== undefined
    ? { status: "pinned", pin: only, ...unackField }
    : { status: "pinned", pin: newest, pins: keys, ...unackField };
}

/** The trusted keys and current pin (plus any unacknowledged subset) from a readable pin lookup. */
export function pinnedKeys(lookup: ReadableIdentityPinLookup): {
  trusted: readonly string[];
  pin: string | null;
  unacknowledged: ReadonlySet<string> | undefined;
} {
  return lookup.status === "pinned"
    ? { trusted: trustedPins(lookup), pin: lookup.pin, unacknowledged: lookup.unacknowledged }
    : { trusted: [], pin: null, unacknowledged: undefined };
}

/** A pinned peer delivering a key none of its pins match. */
export function isUntrustedNewKey(
  pin: string | null,
  publishedIdentity: string | null,
  trusted: readonly string[],
): boolean {
  return pin !== null && !!publishedIdentity && !trusted.includes(publishedIdentity);
}

/** True when a peer has reached MAX_PINS_PER_USER and presents another unseen key. */
export function isPinCapExceeded(
  keyChanged: boolean,
  publishedIdentity: string | null,
  trusted: readonly string[],
): boolean {
  return keyChanged && !!publishedIdentity && !canAddPin(trusted, publishedIdentity);
}
