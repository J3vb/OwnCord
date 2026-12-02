/**
 * Identical GETs in flight at the same moment share one request. Each caller
 * keeps its own AbortSignal and gets its own copy of the answer; the shared
 * request is cancelled only when every caller has aborted.
 */

import { Disposable } from "../disposable";

interface Entry {
  readonly promise: Promise<unknown>;
  readonly owner: Disposable;
  callers: number;
  settled: boolean;
  handedOut: boolean;
}

function abortError(): DOMException {
  // i18n-exempt: AbortError cancellation signal, never rendered
  return new DOMException("The request was cancelled", "AbortError");
}

/** A copy for a later caller; a value that cannot be cloned is handed over as it is. */
function copyOf(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

export interface SharedGets {
  /** Run `start` once per `key` while it is in flight; every caller gets the answer. */
  share<T>(
    key: string,
    start: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Forget every entry: the session ended (its requests are cancelled by the session
   *  itself) or a write started. Callers already joined keep their answer. */
  clear(): void;
  /** Entries in flight. For tests. */
  readonly size: number;
}

export function createSharedGets(): SharedGets {
  const inFlight = new Map<string, Entry>();

  function begin<T>(key: string, start: (signal: AbortSignal) => Promise<T>): Entry {
    const owner = new Disposable();
    const entry: Entry = {
      owner,
      callers: 0,
      settled: false,
      handedOut: false,
      promise: start(owner.signal),
    };
    const finish = (): void => {
      entry.settled = true;
      if (inFlight.get(key) === entry) inFlight.delete(key);
      owner.destroy();
    };
    entry.promise.then(finish, finish);
    inFlight.set(key, entry);
    return entry;
  }

  function leave(key: string, entry: Entry): void {
    entry.callers -= 1;
    if (entry.callers > 0 || entry.settled) return;
    if (inFlight.get(key) === entry) inFlight.delete(key);
    entry.owner.destroy();
  }

  function share<T>(
    key: string,
    start: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted === true) return Promise.reject(abortError());
    const entry = inFlight.get(key) ?? begin(key, start);
    entry.callers += 1;
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        leave(key, entry);
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (value) => {
          if (signal?.aborted === true) return;
          signal?.removeEventListener("abort", onAbort);
          const own = entry.handedOut ? copyOf(value) : value;
          entry.handedOut = true;
          resolve(own as T);
        },
        (err: unknown) => {
          if (signal?.aborted === true) return;
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  return {
    share,
    clear: () => inFlight.clear(),
    get size() {
      return inFlight.size;
    },
  };
}
