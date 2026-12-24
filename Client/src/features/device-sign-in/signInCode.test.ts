import { describe, expect, it } from "vitest";
import { ApiClientError } from "@lib/api";
import { encodeQr } from "@lib/ui/qrCode";
import { decodeQR } from "qr/decode.js";
import {
  addCodeText,
  approveCodeText,
  aroundAddress,
  isLocalOnly,
  parseSignInCode,
  pollFailure,
  retryDelay,
  timeLeft,
} from "./signInCode";

describe("the text in a sign-in code", () => {
  it("names the direction, the version, the server and the code", () => {
    expect(approveCodeText("chat.example.com:8443", "a-_1")).toBe(
      "owncord-signin:ok?v=1&h=chat.example.com%3A8443&c=a-_1",
    );
  });

  it("carries the certificate only when it is known", () => {
    expect(addCodeText("h", "c", "ab".repeat(32))).toBe(
      `owncord-signin:add?v=1&h=h&c=c&fp=${"ab".repeat(32)}`,
    );
    expect(addCodeText("h", "c", undefined)).toBe("owncord-signin:add?v=1&h=h&c=c");
  });
});

describe("reading a scanned text", () => {
  const code = "a-_1".repeat(10);

  it("reads back what the other device shows", () => {
    const fp = "ab".repeat(32);
    const add = addCodeText("[2001:db8::1]:8443", code, fp);
    expect(parseSignInCode(add)).toEqual({
      kind: "add",
      host: "[2001:db8::1]:8443",
      code,
      fingerprint: fp,
      text: add,
    });
    const ok = approveCodeText("chat.example.com", code);
    expect(parseSignInCode(ok)).toEqual({ kind: "ok", host: "chat.example.com", code, text: ok });
  });

  it("reads it from the picture of the code", () => {
    const text = addCodeText("chat.example.com:8443", code, "ab".repeat(32));
    const qr = encodeQr(text)!;
    const dot = 6;
    const side = (qr.size + 8) * dot;
    const data = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const column = Math.floor(x / dot) - 4;
        const row = Math.floor(y / dot) - 4;
        const inside = column >= 0 && row >= 0 && column < qr.size && row < qr.size;
        if (inside && qr.modules[row * qr.size + column] === true) {
          data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
        }
      }
    }
    expect(decodeQR({ width: side, height: side, data })).toBe(text);
  });

  it("knows a code from a newer version", () => {
    expect(parseSignInCode(`owncord-signin:add?v=2&x=1`)).toBe("newer");
  });

  it.each([
    "https://chat.example.com",
    `owncord://invite/abc?host=h&fp=${"ab".repeat(32)}`,
    `owncord-signin:other?v=1&h=h&c=${code}`,
    `owncord-signin:add?v=1&c=${code}`,
    `owncord-signin:add?v=1&h=a%20b&c=${code}`,
    "owncord-signin:add?v=1&h=h&c=short",
    `owncord-signin:add?v=1&h=h&c=${code}&fp=nope`,
    `owncord-signin:add?v=1&h=h&c=${code}&x=${"y".repeat(700)}`,
  ])("takes nothing from %s", (text) => {
    expect(parseSignInCode(text)).toBeNull();
  });
});

it.each([
  ["localhost:8443", true],
  ["127.0.0.1", true],
  ["[::1]:8443", true],
  ["192.168.1.5:8443", false],
  ["localhost.example.com", false],
])("isLocalOnly(%s) is %s", (host, expected) => {
  expect(isLocalOnly(host)).toBe(expected);
});

it.each([
  [102_000, "1:42"],
  [59_001, "1:00"],
  [900, "0:01"],
  [-5, "0:00"],
])("timeLeft(%i) is %s", (ms, expected) => {
  expect(timeLeft(ms)).toBe(expected);
});

it.each([
  [new ApiClientError(404, "NOT_FOUND", "gone"), "gone"],
  [new ApiClientError(403, "FORBIDDEN", "no"), "refused"],
  [new ApiClientError(400, "INVALID_INPUT", "no"), "refused"],
  [new ApiClientError(500, "INTERNAL_ERROR", "db"), "retry"],
  [new ApiClientError(429, "RATE_LIMITED", "slow"), "retry"],
  [new TypeError("offline"), "retry"],
  [new DOMException("ended", "AbortError"), "cancelled"],
])("pollFailure(%s) is %s", (err, expected) => {
  expect(pollFailure(err)).toBe(expected);
});

it("waits as long as the server asks, within bounds", () => {
  expect(retryDelay(new TypeError("offline"))).toBe(2000);
  expect(retryDelay(new ApiClientError(429, "RATE_LIMITED", "slow", 9000))).toBe(9000);
  expect(retryDelay(new ApiClientError(429, "RATE_LIMITED", "slow", 900_000))).toBe(30_000);
});

it("puts only the address in the part streamer mode covers", () => {
  const line = document.createElement("p");
  line.append(...aroundAddress("chat.example.com", (at) => `on ${at} now`));
  expect(line.textContent).toBe("on chat.example.com now");
  expect(line.querySelector("[data-sensitive]")?.textContent).toBe("chat.example.com");
});
