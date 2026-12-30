/**
 * What the presence loops (game, song) know of their frames on the wire: which
 * refusals are theirs, and whose game or song the server shows. A refused frame
 * changes nothing on the server, so what it would have replaced is still shown.
 */

/** Frames kept for matching a refusal to its send. */
const MAX_TRACKED_FRAMES = 8;

interface SentFrame {
  readonly id: string;
  readonly clears: boolean;
  /** What the server showed before this frame. */
  replaced: string | null;
}

export interface SentFrames {
  /** The game's name or the player's id behind what the server shows, or null. */
  readonly shown: string | null;
  /** A frame went out under this envelope id; `next` is null for a clear. */
  sent(id: string, next: string | null): void;
  /** The server refused this id: which kind of frame it was, or null when it is
   *  not one of these. */
  refused(id: string): "set" | "clear" | null;
  /** The server cleared what it showed by itself. */
  serverCleared(): void;
  /** A new connection: the server shows nothing and refuses no older frame. */
  reset(): void;
}

export function createSentFrames(): SentFrames {
  /** Oldest first. */
  const frames: SentFrame[] = [];
  let shown: string | null = null;

  return {
    get shown() {
      return shown;
    },
    sent(id, next) {
      frames.push({ id, clears: next === null, replaced: shown });
      if (frames.length > MAX_TRACKED_FRAMES) frames.shift();
      shown = next;
    },
    refused(id) {
      const at = frames.findIndex((f) => f.id === id);
      const frame = frames[at];
      if (frame === undefined) return null;
      frames.splice(at, 1);
      const later = frames[at];
      if (later === undefined) shown = frame.replaced;
      else later.replaced = frame.replaced;
      return frame.clears ? "clear" : "set";
    },
    serverCleared() {
      shown = null;
      for (const frame of frames) frame.replaced = null;
    },
    reset() {
      shown = null;
      frames.length = 0;
    },
  };
}
