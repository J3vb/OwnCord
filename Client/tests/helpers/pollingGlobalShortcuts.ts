/** A `globalShortcuts` stand-in whose host reports the polling backend with nothing bound. */
export function pollingGlobalShortcuts() {
  return {
    status: async () => ({
      backend: "polling",
      portalVersion: 0,
      triggers: { ptt: null, mute: null, deafen: null },
      canConfigure: false,
      triggersUnnamed: false,
      sessionRefused: false,
    }),
    onStatusChange: () => () => {},
  };
}
