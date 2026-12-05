import type { ReadyChannel } from "../../src/lib/types";

/** The per-viewer fields every ready and targeted channel_create channel carries:
 *  no category and a plain member's verdicts. Spread it first; later keys win. */
export const CHANNEL_VERDICTS: {
  category_id: number;
  can_send: boolean;
  can_delete_others: boolean;
  can_pin: boolean;
} = { category_id: 0, can_send: true, can_delete_others: false, can_pin: false };

/** An uncategorised ready channel with a plain member's verdicts. */
export function readyChannel(
  id: number,
  name: string,
  position = 0,
  type: ReadyChannel["type"] = "text",
): ReadyChannel {
  return { ...CHANNEL_VERDICTS, id, name, type, category: null, position };
}
