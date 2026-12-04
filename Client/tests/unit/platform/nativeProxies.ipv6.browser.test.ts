// @vitest-environment-options {"url": "https://[::1]/"}
// A page served from the IPv6 loopback: a bare "::1" host is the same
// authority as the page's bracketed one, and is matched rather than refused
// as an unparsable host. A bare literal ending in the "443" hextet is another
// address, not "::" with a default port.
import { describe, expect, it } from "vitest";
import { nativeProxies } from "../../../src/platform/browser/nativeProxies";

describe("browser nativeProxies: IPv6 page host", () => {
  it("runs on the page it expects", () => {
    expect(location.host).toBe("[::1]");
  });

  for (const host of ["::1", "[::1]", "[::1]:443"]) {
    it(`treats ${host} as the page's host`, async () => {
      await expect(nativeProxies.ensureHttpProxy(host)).resolves.toBe("https://[::1]");
    });
  }

  for (const host of ["fd00::443", "::", "[::1]:8443"]) {
    it(`refuses ${host}`, async () => {
      await expect(nativeProxies.ensureHttpProxy(host)).rejects.toThrow();
    });
  }
});
