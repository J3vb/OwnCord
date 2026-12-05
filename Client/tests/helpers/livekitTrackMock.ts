// The slice of livekit-client the voice grant tests need: the track sources and their proto ids.
// Used from a vi.mock factory: `vi.mock("livekit-client", async () => (await import(...)).livekitTrackMock())`.
export function livekitTrackMock() {
  return {
    Track: {
      Source: {
        Microphone: "microphone",
        ScreenShare: "screen_share",
        Camera: "camera",
        ScreenShareAudio: "screen_share_audio",
      },
      sourceToProto: (source: string) =>
        source === "screen_share"
          ? 3
          : source === "camera"
            ? 1
            : source === "screen_share_audio"
              ? 4
              : 2,
    },
  };
}
