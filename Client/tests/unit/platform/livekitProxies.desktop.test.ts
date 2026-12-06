// Desktop binding for the LiveKit-proxies suite: `platform/desktop`'s
// `nativeProxies`, which now holds the server host and the tunnel that
// `LiveKitUrlResolver` held. The suite also runs in
// `livekitProxies.legacy.test.ts` against the class, which still exists as the
// LiveKit session's handle; green in both is the evidence the move changed
// nothing.
//
// The server host is module state, so each test needs a fresh module instance.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LiveKitProxiesSeam } from "./livekitProxies.suite";
import { describeLiveKitProxiesSuite, livekitNativeControl } from "./livekitProxies.suite";
import * as lm from "../../helpers/loggerMock";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@lib/logger", () => lm.loggerMock());

describeLiveKitProxiesSuite(async () => {
  vi.resetModules();
  invoke.mockReset().mockResolvedValue(undefined);
  const mod = await import("../../../src/platform/desktop/nativeProxies");
  const desktopBinding: LiveKitProxiesSeam = mod.nativeProxies;
  return {
    subject: desktopBinding,
    native: livekitNativeControl(invoke),
  };
});

// Linux has no direct_url exception: its native (Rust) voice path applies the
// same loopback ws:/http: rule as every other platform. Anything else —
// notably a docker-compose service name like `ws://livekit:7880` that resolves
// only inside the compose network — goes through the /livekit tunnel.
describe("nativeProxies on the Linux desktop (native voice)", () => {
  afterEach(() => {
    vi.doUnmock("../../../src/lib/hostOs");
  });

  async function resolveOnLinux(directUrl: string): Promise<string> {
    vi.resetModules();
    vi.doMock("../../../src/lib/hostOs", () => ({
      isLinuxDesktop: () => true,
    }));
    invoke.mockReset().mockResolvedValue({ port: 40123, token: "tun" });
    const { nativeProxies } = await import("../../../src/platform/desktop/nativeProxies");
    nativeProxies.setLiveKitServerHost("localhost:8443");
    return nativeProxies.resolveLiveKitUrl("/livekit/rtc", directUrl);
  }

  for (const directUrl of ["ws://localhost:7880", "ws://127.0.0.1:7880"]) {
    test(`keeps a loopback direct URL ${directUrl}`, async () => {
      await expect(resolveOnLinux(directUrl)).resolves.toBe(directUrl);
    });
  }

  // The Docker-host case: server on localhost, LiveKit's direct_url points at
  // the compose-internal service name (ws://livekit:7880), which does not
  // resolve on the host. wss: and IPv6 loopback get no Linux-only pass either.
  for (const directUrl of [
    "wss://localhost:7880",
    "ws://[::1]:7880",
    "ws://livekit:7880",
    "ws://my-host:7880",
  ]) {
    test(`tunnels a direct URL the shared rule rejects: ${directUrl}`, async () => {
      await expect(resolveOnLinux(directUrl)).resolves.toBe("ws://127.0.0.1:40123/tun/livekit/rtc");
    });
  }
});

// The tunnel target always names a port, and an IPv6 server host is bracketed
// so its last hextet is never read as one.
describe("nativeProxies: tunnel target for the server host", () => {
  for (const [serverHost, remoteHost] of [
    ["chat.example", "chat.example:443"],
    ["chat.example:8443", "chat.example:8443"],
    ["fd00::443", "[fd00::443]:443"],
    ["::1", "[::1]:443"],
    ["[::1]", "[::1]:443"],
    ["[2001:db8::1]:7443", "[2001:db8::1]:7443"],
  ] as const) {
    test(`tunnels ${serverHost} to ${remoteHost}`, async () => {
      vi.resetModules();
      invoke.mockReset().mockResolvedValue({ port: 40123, token: "tun" });
      const { nativeProxies } = await import("../../../src/platform/desktop/nativeProxies");
      nativeProxies.setLiveKitServerHost(serverHost);
      await expect(nativeProxies.resolveLiveKitUrl("/livekit/rtc")).resolves.toBe(
        "ws://127.0.0.1:40123/tun/livekit/rtc",
      );
      expect(invoke).toHaveBeenCalledWith("start_livekit_proxy", { remoteHost });
    });
  }
});

// A server on the IPv6 loopback gets its voice through the tunnel, not the
// direct `ws://[::1]:7880` URL: connect-src cannot list a bracketed IPv6
// host-source (Chromium logs "invalid source ... It will be ignored" and the
// webview would block the socket), so the only loopback origin the webview may
// open is the tunnel's ws://127.0.0.1:{port}.
describe("nativeProxies: voice join on an IPv6 loopback server", () => {
  for (const [serverHost, remoteHost] of [
    ["[::1]:8443", "[::1]:8443"],
    ["[::1]", "[::1]:443"],
    ["::1", "[::1]:443"],
  ] as const) {
    for (const directUrl of ["ws://[::1]:7880", "http://[::1]:7880"]) {
      test(`tunnels ${directUrl} for server ${serverHost}`, async () => {
        vi.resetModules();
        invoke.mockReset().mockResolvedValue({ port: 40123, token: "tun" });
        const { nativeProxies } = await import("../../../src/platform/desktop/nativeProxies");
        nativeProxies.setLiveKitServerHost(serverHost);
        await expect(nativeProxies.resolveLiveKitUrl("/livekit/rtc", directUrl)).resolves.toBe(
          "ws://127.0.0.1:40123/tun/livekit/rtc",
        );
        expect(invoke).toHaveBeenCalledWith("start_livekit_proxy", { remoteHost });
      });
    }
  }
});
