// @ts-check

// Which area a mutated source file belongs to. packShards() packs each area
// on its own, so a new file only reshuffles the shards of its own area, and
// the nightly report groups by the same names.
//
// Rules are tried in order and the first match wins; the last rule is the
// catch-all, so a file under no rule still lands somewhere. An area is named
// after a legacy name (see LEGACY_AREAS) or extends one with a dash suffix
// ("livekit-lib"): the old six-shard workflow on main keeps working because
// each legacy name maps to every area that carries it.
//
// Each matcher is a glob that node:path.matchesGlob understands.

/** @type {ReadonlyArray<readonly [string, readonly string[]]>} */
export const AREAS = [
  ["livekit", ["src/features/voice/**", "src/lib/hostPlatform.ts"]],
  ["livekit-lib", ["src/lib/voice/**"]],
  [
    "audio-media",
    ["src/features/voice-messages/**", "src/lib/media/**", "src/features/channels/**"],
  ],
  [
    "transport-auth",
    [
      "src/app/**",
      "src/features/connection/**",
      "src/features/push/**",
      "src/lib/net/**",
      "src/lib/api*.ts",
      "src/lib/ws*.ts",
      "src/lib/typesRest.ts",
      "src/lib/hostOs.ts",
    ],
  ],
  ["stores", ["src/stores/**"]],
  [
    "safety-moderation",
    [
      "src/features/content-consent/**",
      "src/features/message-requests/**",
      "src/features/moderation/**",
      "src/features/reports/**",
      "src/features/safety/**",
      "src/features/settings/**",
      "src/features/streamer-mode/**",
      "src/features/uploads/**",
      "src/features/zoom/**",
    ],
  ],
  ["lib-rest-messaging", ["src/features/messaging/**"]],
  ["lib-rest-lib", ["src/lib/**"]],
  ["lib-rest", ["**"]],
];

// The six names the workflow on main still passes as STRYKER_SHARD until a
// release carries the numbered matrix there.
export const LEGACY_AREAS = [
  "livekit",
  "audio-media",
  "transport-auth",
  "lib-rest",
  "stores",
  "safety-moderation",
];
