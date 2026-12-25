// Which browser console lines fail a mocked case, kept free of Playwright
// imports so it unit-tests under jsdom.

/**
 * The client drops a server frame that does not match its wire shapes and
 * says so only in a warning. A mock that sends one tests nothing it meant to,
 * and a case asserting that something does not appear would still pass, so
 * the warning fails the case like an error does.
 */
const FRAME_SHAPE_WARNING = /Invalid WS (?:frame|message)/;

/**
 * The client refuses a REST reply that does not match the shape its call names
 * (lib/apiReply.ts) and logs the method, the path without its query, the field
 * and what it expected. The page sees an error the real server would not cause.
 */
const REPLY_SHAPE_WARNING = /Response is not the expected shape \{method: (\S+), path: ([^,}]+)/;

/**
 * Routes, as `"METHOD /path"` with the path exactly as the client logs it, whose
 * mis-shaped reply a case sends on purpose to test how the client handles it.
 */
export type ReplyShapeOptOut = readonly string[];

/**
 * The failure a console line stands for, or null when it is not one. A
 * mis-shaped reply on an opted-out route is not one; any other route still is.
 */
export function runtimeError(
  type: string,
  text: string,
  replyShapeOptOut: ReplyShapeOptOut = [],
): string | null {
  if (type === "error") return text.startsWith("[tauri-mock]") ? text : null;
  if (type !== "warning") return null;
  if (FRAME_SHAPE_WARNING.test(text)) return text;
  const reply = REPLY_SHAPE_WARNING.exec(text);
  if (reply === null) return null;
  const route = `${reply[1]} ${reply[2]}`;
  if (replyShapeOptOut.includes(route)) return null;
  return `Mocked reply to ${route} is not the shape the client reads (fix the mock, or opt the route out with replyShapeOptOut if the case sends it on purpose): ${text}`;
}
