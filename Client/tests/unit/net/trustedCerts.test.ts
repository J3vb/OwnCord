import { describe, expect, it } from "vitest";
import { noteTrustedCert, trustedCertForLink } from "@lib/net/trustedCerts";

const COLON =
  "ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01:cd:23:ef:45:ab:01";

describe("trustedCerts", () => {
  it("gives the trusted pin back as 64 hex digits, under the normalised host", () => {
    noteTrustedCert("chat.example.com", COLON.toUpperCase());
    expect(trustedCertForLink("Chat.Example.com:443")).toBe(COLON.replaceAll(":", ""));
  });

  it("keeps ports apart and ignores text that is not a pin", () => {
    noteTrustedCert("h.test:8443", COLON);
    noteTrustedCert("h.test:9443", "not-a-pin");
    expect(trustedCertForLink("h.test")).toBeUndefined();
    expect(trustedCertForLink("h.test:9443")).toBeUndefined();
    expect(trustedCertForLink("h.test:8443")).toHaveLength(64);
  });
});
