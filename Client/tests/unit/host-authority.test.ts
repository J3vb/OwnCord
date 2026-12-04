// The shared server-host helpers in lib/net/hostNormalize.ts and the loopback
// test in lib/voice/livekitAddress.ts. Every caller that turns a stored host
// into an authority or a tunnel target goes through these, so a bare IPv6
// literal ending in the "443" hextet and the bare loopback "::1" must come out
// the same way everywhere.
import { describe, expect, it } from "vitest";
import { hostWithDefaultPort, normalizeServerAuthority } from "../../src/lib/net/hostNormalize";
import { isLoopbackDirectUrl, isLoopbackHost } from "../../src/lib/voice/livekitAddress";

describe("normalizeServerAuthority", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["Example.COM:443", "example.com"],
    ["example.com:8443", "example.com:8443"],
    ["fd00::443", "[fd00::443]"],
    ["::1", "[::1]"],
    ["[::1]", "[::1]"],
    ["[::1]:443", "[::1]"],
    ["[::1]:8443", "[::1]:8443"],
    ["[FD00::1]", "[fd00::1]"],
    ["2001:DB8::1", "[2001:db8::1]"],
    ["127.0.0.1:443", "127.0.0.1"],
  ];
  for (const [input, expected] of cases) {
    it(`normalizes ${input} to ${expected}`, () => {
      expect(normalizeServerAuthority(input)).toBe(expected);
    });
  }

  it("matches the authority WHATWG URL reports for every case", () => {
    for (const [input] of cases) {
      expect(normalizeServerAuthority(input), input).toBe(
        new URL(`https://${normalizeServerAuthority(input)}`).host,
      );
    }
  });
});

describe("hostWithDefaultPort", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["chat.example", "chat.example:443"],
    ["chat.example:8443", "chat.example:8443"],
    ["127.0.0.1", "127.0.0.1:443"],
    ["fd00::443", "[fd00::443]:443"],
    ["::1", "[::1]:443"],
    ["[::1]", "[::1]:443"],
    ["[::1]:7880", "[::1]:7880"],
  ];
  for (const [input, expected] of cases) {
    it(`gives ${input} the port ${expected}`, () => {
      expect(hostWithDefaultPort(input)).toBe(expected);
    });
  }

  it("appends the default port it is given", () => {
    expect(hostWithDefaultPort("chat.example", 8443)).toBe("chat.example:8443");
    expect(hostWithDefaultPort("::1", 8443)).toBe("[::1]:8443");
  });
});

describe("isLoopbackHost", () => {
  for (const host of [
    "localhost",
    "LocalHost:8443",
    "127.0.0.1",
    "127.0.0.1:7880",
    "::1",
    "[::1]",
    "[::1]:7880",
  ]) {
    it(`treats ${host} as this machine`, () => {
      expect(isLoopbackHost(host)).toBe(true);
    });
  }

  for (const host of [
    "",
    "chat.example",
    "localhost.example",
    "127.0.0.2",
    "fd00::1",
    "[fd00::1]:443",
    "::",
  ]) {
    it(`does not treat ${JSON.stringify(host)} as this machine`, () => {
      expect(isLoopbackHost(host)).toBe(false);
    });
  }
});

describe("isLoopbackDirectUrl", () => {
  it("allows the loopback origins connect-src lists", () => {
    expect(isLoopbackDirectUrl("ws://localhost:7880")).toBe(true);
    expect(isLoopbackDirectUrl("http://127.0.0.1:7880")).toBe(true);
  });

  it("refuses the IPv6 loopback, which connect-src does not list", () => {
    expect(isLoopbackDirectUrl("ws://[::1]:7880")).toBe(false);
    expect(isLoopbackDirectUrl("http://[::1]:7880")).toBe(false);
  });

  it("refuses a TLS scheme, another host and an unparsable URL", () => {
    expect(isLoopbackDirectUrl("wss://localhost:7880")).toBe(false);
    expect(isLoopbackDirectUrl("ws://livekit:7880")).toBe(false);
    expect(isLoopbackDirectUrl("not a url")).toBe(false);
  });
});
