// The registered Windows capture capability: a facade that loads the host
// bindings (`./hostCaptureService.ts`) on first use, so they cost the startup
// chunk nothing.
import type { HostCapture } from "../contracts/hostCapture";

async function service(): Promise<HostCapture> {
  return (await import("./hostCaptureService")).hostCapture;
}

export const hostCapture: HostCapture = {
  available: async () => (await service()).available(),
  sources: async (thumbnails) => (await service()).sources(thumbnails),
  start: async (request) => (await service()).start(request),
  update: async (request) => (await service()).update(request),
  stop: async (capture) => (await service()).stop(capture),
};
