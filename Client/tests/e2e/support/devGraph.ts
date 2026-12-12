/**
 * Some mocked cases reach the app's source modules through the Vite dev
 * server (`import("/src/...")`) to set a state no mock frame can produce. The
 * production preview serves only the bundle, so there those cases skip and run
 * in the smoke job instead, which picks them up by their tag.
 *
 * On the dev server the same import failing is a real failure (a moved module
 * or a renamed export), so it throws rather than skipping: a skip there would
 * leave the case run nowhere while every job stays green.
 */
import type { Page } from "@playwright/test";
import { test } from "../fixtures";
import { DEV_GRAPH_TAG } from "./devGraphTag";

const DEFAULT_REASON = "needs the dev server's modules";

/** True when the page was served by the Vite dev server. */
async function servedByDevServer(page: Page): Promise<boolean> {
  return page.evaluate(() => document.querySelector('script[src="/@vite/client"]') !== null);
}

/**
 * Call right after a dev-graph helper: `reached` is its result. Skips on the
 * production preview, and fails on the dev server, where the module graph is
 * there to be reached.
 */
export async function requireDevGraph(
  page: Page,
  reached: boolean,
  reason: string = DEFAULT_REASON,
): Promise<void> {
  if (reached) return;
  if (await servedByDevServer(page)) {
    throw new Error(
      `${reason}, and the dev server is serving this run: the import or the call failed. ` +
        "A moved module or a renamed export is the usual cause.",
    );
  }
  if (!test.info().tags.includes(DEV_GRAPH_TAG)) {
    throw new Error(
      `this case needs the dev server, so it must carry { tag: "${DEV_GRAPH_TAG}" } ` +
        "(on the test or its describe) for the smoke run to pick it up",
    );
  }
  test.skip(true, reason);
}
