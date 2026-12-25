/**
 * A DM call through the real server and SFU: the ring reaches the callee, a
 * decline reaches the caller, and an accepted call carries decoded audio both
 * ways.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { sendAndSee, signIn, userIds } from "./serverApi";
import { expectDecodedMedia } from "../support/media";
import type { TestServer } from "../support/server";

test.use({ media: true });
test.setTimeout(120_000);

const banner = (page: Page) => page.getByTestId("incoming-call-banner");
const panel = (page: Page) => page.getByTestId("dm-call-panel");
const voiceWidget = (page: Page) => page.locator(".voice-widget.visible");

/** Alice opens the DM from People and writes first; bob accepts the request
 *  over REST, so the conversation is trusted and a ring is not filtered. */
async function acceptedDm(server: TestServer, alice: Page): Promise<void> {
  const bobId = (await userIds(server))("bob");
  await alice.getByTestId("server-rail-home").click();
  await alice.getByTestId(`people-message-${String(bobId)}`).click();
  await expect(alice.getByTestId("chat-header-name")).toHaveText("bob");
  await sendAndSee(alice, "call me");
  const bobToken = await signIn(server, "bob");
  const inbox = (await server.api("/api/v1/dm-requests", undefined, bobToken)) as {
    requests: { id: number }[];
  };
  expect(inbox.requests).toHaveLength(1);
  await server.api(`/api/v1/dm-requests/${String(inbox.requests[0]!.id)}/accept`, {}, bobToken);
}

async function expectInCall(page: Page, name: string): Promise<void> {
  await expect(voiceWidget(page).locator(".vw-channel")).toHaveText(name);
  await expect(voiceWidget(page)).toContainText("Voice Connected", { timeout: 30_000 });
}

test("a DM call rings, can be declined, and once accepted carries audio both ways", async ({
  alice,
  bob,
  server,
}) => {
  await acceptedDm(server, alice);

  await alice.getByTestId("call-btn").click();
  await expectInCall(alice, "bob");
  await expect(panel(alice)).toHaveAttribute("data-state", "outgoing");

  // The decline travels back to the caller, who stays in the call.
  await expect(bob.getByTestId("incoming-call-title")).toHaveText("alice is calling");
  await bob.getByTestId("incoming-call-decline").click();
  await expect(banner(bob)).toBeHidden();
  await expect(panel(alice)).toHaveAttribute("data-state", "unanswered");
  await expect(panel(alice).getByTestId("dcp-caption")).toHaveText("bob declined the call");
  await expect(voiceWidget(bob)).toBeHidden();

  // Ring again waits out the server's ring window, then bob accepts.
  await panel(alice).getByTestId("dcp-ring-again").click();
  await expect(bob.getByTestId("incoming-call-title")).toHaveText("alice is calling");
  await bob.getByTestId("incoming-call-accept").click();
  await expect(banner(bob)).toBeHidden();
  await expectInCall(bob, "alice");
  await expect(panel(alice)).toHaveAttribute("data-state", "connected");
  await expectDecodedMedia(alice);
  await expectDecodedMedia(bob);
});
