import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answeredLook,
  matchesListedCert,
  noteListedCert,
  renewListedCerts,
  startLook,
} from "../../src/lib/net/listedCert";

const FP = "ab:cd";

afterEach(() => noteListedCert("a.example:8443", ""));

describe("the certificate the server list gives", () => {
  it("compares by host and fingerprint, whatever their letter case", () => {
    noteListedCert("A.example:8443", FP);
    expect(matchesListedCert("a.example:8443", "AB:CD")).toBe(true);
    expect(matchesListedCert("a.example:8443", "AB:CE")).toBe(false);
  });

  it("says nothing for a host the list has no fingerprint for", () => {
    expect(matchesListedCert("a.example:8443", FP)).toBeNull();
    noteListedCert("a.example:8443", FP);
    noteListedCert("a.example:8443", "");
    expect(matchesListedCert("a.example:8443", FP)).toBeNull();
  });

  it("follows a newer copy of the list", () => {
    noteListedCert("A.example:8443", FP);
    renewListedCerts((host) => (host === "a.example:8443" ? "ab:ce" : undefined));
    expect(matchesListedCert("a.example:8443", FP)).toBe(false);
    renewListedCerts(() => undefined);
    expect(matchesListedCert("a.example:8443", FP)).toBeNull();
  });
});

describe("a look at a server", () => {
  it("takes the first-use answer until it ends", () => {
    const onAnswer = vi.fn();
    const end = startLook("A.example:8443", onAnswer);
    expect(answeredLook("a.example:8443")).toBe(true);
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(answeredLook("b.example:8443")).toBe(false);
    end();
    expect(answeredLook("a.example:8443")).toBe(false);
  });

  it("is not ended by an earlier look at the same server", () => {
    const endFirst = startLook("a.example:8443", vi.fn());
    const endSecond = startLook("a.example:8443", vi.fn());
    endFirst();
    expect(answeredLook("a.example:8443")).toBe(true);
    endSecond();
    expect(answeredLook("a.example:8443")).toBe(false);
  });
});
